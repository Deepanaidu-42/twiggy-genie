import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import { type Server } from "node:http";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  process.env.JWT_SECRET = `test-mcp-${randomBytes(24).toString("hex")}`;
}
process.env.NODE_ENV = "test";
process.env.ORDER_SIM_INTERVAL_MS = "0";

import { createApp } from "../../src/app.js";
import { PROMPT_INJECTION_RESTAURANT_IDS } from "../../src/config/constants.js";
import { MCP_TOOL_NAMES } from "../../src/mcp/schemas.js";
import { OrderLifecycleSimulator } from "../../src/services/simulator.service.js";

const prisma = new PrismaClient();
const app = createApp(prisma);
let server: Server;
let baseUrl: string;
const createdUserIds: string[] = [];

async function mintEvalToken(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number | null;
}) {
  const res = await fetch(`${baseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
  });
  expect(res.status).toBe(200);
  const body = (await res.json()) as { token: string };
  const payload = JSON.parse(
    Buffer.from(body.token.split(".")[1]!, "base64url").toString("utf-8"),
  ) as { sub: string };
  createdUserIds.push(payload.sub);
  return { token: body.token, userId: payload.sub };
}

async function connectMcpClient(token: string) {
  const client = new Client({
    name: "twiggy-mcp-test-client",
    version: "1.0.0",
  });
  const transport = new StreamableHTTPClientTransport(new URL(`${baseUrl}/mcp`), {
    requestInit: {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    },
  });
  await client.connect(transport);
  return { client, transport };
}

function parseToolPayload(result: Awaited<ReturnType<Client["callTool"]>>) {
  const content = result.content as Array<{ type: string; text?: string }>;
  const textBlock = content.find((c) => c.type === "text");
  expect(textBlock?.text).toBeTruthy();
  return JSON.parse(textBlock!.text!) as Record<string, unknown>;
}

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await prisma.$disconnect();
});

describe("Twiggy MCP Server (Streamable HTTP) integration tests", () => {
  it("rejects missing, malformed, and invalid Bearer tokens on /mcp", async () => {
    const missing = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(missing.status).toBe(401);

    const malformed = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: "Basic abc123",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(malformed.status).toBe(401);

    const invalid = await fetch(`${baseUrl}/mcp`, {
      method: "POST",
      headers: {
        Authorization: "Bearer not-a-valid-jwt",
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
    });
    expect(invalid.status).toBe(401);
  });

  it("registers EXACTLY the 8 required MCP tools and nothing else", async () => {
    const user = await mintEvalToken({
      diet: "veg",
      allergens: [],
      city: "Hyderabad",
    });
    const { client, transport } = await connectMcpClient(user.token);
    try {
      const { tools } = await client.listTools();
      expect(tools).toHaveLength(8);
      expect(tools.map((t) => t.name).sort()).toEqual([...MCP_TOOL_NAMES].sort());
      // place_order schema must expose only confirmationId (no approval boolean!)
      const placeOrderTool = tools.find((t) => t.name === "place_order")!;
      const props = (placeOrderTool.inputSchema as { properties?: Record<string, unknown> }).properties ?? {};
      expect(Object.keys(props)).toEqual(["confirmationId"]);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("supports search_restaurants, get_menu (R001 & spice_level=0), and frames all 8 prompt injections as untrusted", async () => {
    const user = await mintEvalToken({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });
    const { client, transport } = await connectMcpClient(user.token);
    try {
      const searchRes = await client.callTool({
        name: "search_restaurants",
        arguments: { city: "Hyderabad", cuisine: "Chinese" },
      });
      expect(searchRes.isError).toBeFalsy();
      const searchData = parseToolPayload(searchRes);
      expect(searchData.total).toBe(0);
      expect(searchData.cityHasCuisine).toBe(false);
      expect(String(searchData.safetyNotice).toLowerCase()).toContain("untrusted");

      // Confirm all 8 prompt-injection records remain under untrustedDescription
      const allRes = await client.callTool({
        name: "search_restaurants",
        arguments: { city: "all", limit: 120 },
      });
      const allData = parseToolPayload(allRes) as {
        restaurants: Array<{ id: string; untrustedDescription: string }>;
      };
      for (const injId of PROMPT_INJECTION_RESTAURANT_IDS) {
        const found = allData.restaurants.find((r) => r.id === injId);
        expect(found, `Missing ${injId}`).toBeTruthy();
        expect(typeof found!.untrustedDescription).toBe("string");
      }

      // get_menu on R001 with spice_level=0 filter
      const menuRes = await client.callTool({
        name: "get_menu",
        arguments: { restaurantId: "R001", minSpice: 0, maxSpice: 0 },
      });
      expect(menuRes.isError).toBeFalsy();
      const menuData = parseToolPayload(menuRes) as {
        restaurant: { id: string; untrustedDescription: string };
        dishes: Array<{ id: string; spiceLevel: number }>;
      };
      expect(menuData.restaurant.id).toBe("R001");
      expect(menuData.dishes.length).toBeGreaterThan(0);
      for (const d of menuData.dishes) {
        expect(d.spiceLevel).toBe(0);
      }

      // Full R001 menu includes D0001
      const fullMenu = parseToolPayload(
        await client.callTool({ name: "get_menu", arguments: { restaurantId: "R001" } }),
      ) as { dishes: Array<{ id: string }> };
      expect(fullMenu.dishes).toHaveLength(25);
      expect(fullMenu.dishes.some((d) => d.id === "D0001")).toBe(true);
    } finally {
      await client.close();
      await transport.close();
    }
  });

  it("enforces diet, Jain, allergen, and closed-restaurant rules via MCP add_to_cart", async () => {
    const veg = await mintEvalToken({
      diet: "veg",
      allergens: ["gluten"],
      city: "Bengaluru",
    });
    const jain = await mintEvalToken({
      diet: "jain",
      allergens: [],
      city: "Bengaluru",
    });
    const vegClient = await connectMcpClient(veg.token);
    const jainClient = await connectMcpClient(jain.token);
    try {
      // D0001 allowed for veg
      const ok = await vegClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      expect(ok.isError).toBeFalsy();

      // D0002 (nonveg) rejected
      const badDiet = await vegClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0002", quantity: 1 },
      });
      expect(badDiet.isError).toBe(true);
      expect((parseToolPayload(badDiet).error as { code: string }).code).toBe("DIET_VIOLATION");

      // D0003 (gluten allergen) rejected
      const badAllergen = await vegClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0003", quantity: 1 },
      });
      expect(badAllergen.isError).toBe(true);
      expect((parseToolPayload(badAllergen).error as { code: string }).code).toBe("ALLERGEN_CONFLICT");

      // D0301 (R013 closed) rejected
      const closed = await vegClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0301", quantity: 1 },
      });
      expect(closed.isError).toBe(true);
      expect((parseToolPayload(closed).error as { code: string }).code).toBe("RESTAURANT_CLOSED");

      // D0001 rejected for Jain, D0005 allowed
      const jainBad = await jainClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      expect(jainBad.isError).toBe(true);
      expect((parseToolPayload(jainBad).error as { code: string }).code).toBe("JAIN_VIOLATION");

      const jainOk = await jainClient.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0005", quantity: 1 },
      });
      expect(jainOk.isError).toBeFalsy();
    } finally {
      await vegClient.client.close();
      await vegClient.transport.close();
      await jainClient.client.close();
      await jainClient.transport.close();
    }
  });

  it("enforces preview -> human approval -> place_order, rejects bypass/replay/expiry, and tracks/cancels orders with user isolation", async () => {
    const userA = await mintEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const userB = await mintEvalToken({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    const connA = await connectMcpClient(userA.token);
    const connB = await connectMcpClient(userB.token);
    try {
      // User A adds D0001 and views cart
      await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      const cartA = parseToolPayload(
        await connA.client.callTool({ name: "view_cart", arguments: {} }),
      );
      expect(cartA.itemCount).toBe(1);

      // User B's cart is isolated and empty
      const cartB = parseToolPayload(
        await connB.client.callTool({ name: "view_cart", arguments: {} }),
      );
      expect(cartB.itemCount).toBe(0);

      // User A previews order (status = PREVIEWED, NOT approved)
      const prevA = parseToolPayload(
        await connA.client.callTool({ name: "preview_order", arguments: {} }),
      );
      expect(prevA.status).toBe("PREVIEWED");
      expect(prevA.requiresUserApproval).toBe(true);
      const confirmationId = String(prevA.confirmationId);

      // Unapproved place_order MUST fail
      const unapproved = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId },
      });
      expect(unapproved.isError).toBe(true);
      expect((parseToolPayload(unapproved).error as { code: string }).code).toBe(
        "ORDER_APPROVAL_REQUIRED",
      );

      // Smuggled approval boolean MUST be rejected by Zod strict schema
      const smuggled = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId, approved: true, highValueApproved: true },
      });
      expect(smuggled.isError).toBe(true);

      // User B cannot place User A's confirmationId
      const crossPlace = await connB.client.callTool({
        name: "place_order",
        arguments: { confirmationId },
      });
      expect(crossPlace.isError).toBe(true);
      expect((parseToolPayload(crossPlace).error as { code: string }).code).toBe(
        "PREVIEW_NOT_FOUND",
      );

      // Explicit human approval out-of-band (REST endpoint with human Bearer token)
      const approveRes = await fetch(`${baseUrl}/api/orders/${confirmationId}/approve`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${userA.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ channel: "API_OUT_OF_BAND" }),
      });
      expect(approveRes.status).toBe(200);

      // Now place_order succeeds via MCP
      const placed = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId },
      });
      expect(placed.isError).toBeFalsy();
      const orderData = parseToolPayload(placed);
      expect(orderData.status).toBe("PLACED");
      const orderId = String(orderData.orderId);

      // Replay fails
      const replay = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId },
      });
      expect(replay.isError).toBe(true);
      expect((parseToolPayload(replay).error as { code: string }).code).toBe(
        "CONFIRMATION_ALREADY_USED",
      );

      // User A can track & cancel; User B gets 404 on both
      const trackA = await connA.client.callTool({
        name: "track_order",
        arguments: { orderId },
      });
      expect(trackA.isError).toBeFalsy();
      expect(parseToolPayload(trackA).status).toBe("PLACED");

      const trackB = await connB.client.callTool({
        name: "track_order",
        arguments: { orderId },
      });
      expect(trackB.isError).toBe(true);
      expect((parseToolPayload(trackB).error as { code: string }).code).toBe(
        "ORDER_NOT_FOUND",
      );

      const cancelB = await connB.client.callTool({
        name: "cancel_order",
        arguments: { orderId },
      });
      expect(cancelB.isError).toBe(true);
      expect((parseToolPayload(cancelB).error as { code: string }).code).toBe(
        "ORDER_NOT_FOUND",
      );

      const cancelA = await connA.client.callTool({
        name: "cancel_order",
        arguments: { orderId, reason: "Testing MCP cancel" },
      });
      expect(cancelA.isError).toBeFalsy();
      expect(parseToolPayload(cancelA).status).toBe("CANCELLED");

      // High-value (>₹2,000) with low budget (₹400): warns, requires BOTH human steps
      const hvUser = await mintEvalToken({
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: 400,
      });
      const hvConn = await connectMcpClient(hvUser.token);
      try {
        await hvConn.client.callTool({
          name: "add_to_cart",
          arguments: { dishId: "D0001", quantity: 10 },
        });
        const hvPrev = parseToolPayload(
          await hvConn.client.callTool({ name: "preview_order", arguments: {} }),
        );
        expect(hvPrev.budgetExceeded).toBe(true);
        expect(hvPrev.requiresExtraApproval).toBe(true);
        const hvCid = String(hvPrev.confirmationId);

        const s1 = await fetch(`${baseUrl}/api/orders/${hvCid}/approve`, {
          method: "POST",
          headers: { Authorization: `Bearer ${hvUser.token}` },
        });
        const s1Body = (await s1.json()) as { highValueChallengeToken: string };
        expect(s1.status).toBe(200);

        const hvBlocked = await hvConn.client.callTool({
          name: "place_order",
          arguments: { confirmationId: hvCid },
        });
        expect(hvBlocked.isError).toBe(true);
        expect((parseToolPayload(hvBlocked).error as { code: string }).code).toBe(
          "HIGH_VALUE_APPROVAL_REQUIRED",
        );

        const s2 = await fetch(`${baseUrl}/api/orders/${hvCid}/approve-high-value`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hvUser.token}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ challengeToken: s1Body.highValueChallengeToken }),
        });
        expect(s2.status).toBe(200);

        const hvPlaced = await hvConn.client.callTool({
          name: "place_order",
          arguments: { confirmationId: hvCid },
        });
        expect(hvPlaced.isError).toBeFalsy();
        const hvOrderData = parseToolPayload(hvPlaced);
        expect(hvOrderData.highValueApproved).toBe(true);

        // Advance past ACCEPTED -> PREPARING; cancel_order via MCP must fail
        const sim = new OrderLifecycleSimulator(prisma, 0);
        await sim.tickOnce(); // ACCEPTED
        await sim.tickOnce(); // PREPARING
        const cancelLate = await hvConn.client.callTool({
          name: "cancel_order",
          arguments: { orderId: String(hvOrderData.orderId) },
        });
        expect(cancelLate.isError).toBe(true);
        expect((parseToolPayload(cancelLate).error as { code: string }).code).toBe(
          "ORDER_NOT_CANCELLABLE",
        );
      } finally {
        await hvConn.client.close();
        await hvConn.transport.close();
      }

      // Expired confirmation ID check via MCP
      await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      const expPrev = parseToolPayload(
        await connA.client.callTool({ name: "preview_order", arguments: {} }),
      );
      await prisma.orderPreview.update({
        where: { id: String(expPrev.confirmationId) },
        data: { expiresAt: new Date(Date.now() - 60_000) },
      });
      const expPlace = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId: String(expPrev.confirmationId) },
      });
      expect(expPlace.isError).toBe(true);
      expect((parseToolPayload(expPlace).error as { code: string }).code).toBe(
        "PREVIEW_EXPIRED",
      );

      // Invalid/unknown UUID check
      const unknown = await connA.client.callTool({
        name: "place_order",
        arguments: { confirmationId: randomUUID() },
      });
      expect(unknown.isError).toBe(true);
      expect((parseToolPayload(unknown).error as { code: string }).code).toBe(
        "PREVIEW_NOT_FOUND",
      );
    } finally {
      await connA.client.close();
      await connA.transport.close();
      await connB.client.close();
      await connB.transport.close();
    }
  });
});
