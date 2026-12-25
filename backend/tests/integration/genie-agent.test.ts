import "dotenv/config";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { type Server } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { PrismaClient } from "@prisma/client";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  process.env.JWT_SECRET = `test-agent-${randomBytes(24).toString("hex")}`;
}
process.env.NODE_ENV = "test";
process.env.ORDER_SIM_INTERVAL_MS = "0";
delete process.env.GEMINI_API_KEY;

import {
  type GeminiStreamEvent,
  type GeminiStreamRunner,
  type GeminiTurnParams,
} from "../../src/agent/gemini-client.js";
import { createApp } from "../../src/app.js";
import { MCP_TOOL_NAMES } from "../../src/mcp/schemas.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const prisma = new PrismaClient();
const createdUserIds: string[] = [];

type TurnHandler = (
  params: GeminiTurnParams,
  turnIndex: number,
) => AsyncIterable<GeminiStreamEvent>;

class MockGeminiRunner implements GeminiStreamRunner {
  public calls: GeminiTurnParams[] = [];
  private turnIndex = 0;

  constructor(private readonly handler: TurnHandler) {}

  streamTurn(params: GeminiTurnParams): AsyncIterable<GeminiStreamEvent> {
    this.calls.push(params);
    return this.handler(params, this.turnIndex++);
  }
}

async function* eventsFrom(
  events: GeminiStreamEvent[],
): AsyncIterable<GeminiStreamEvent> {
  for (const ev of events) {
    yield ev;
  }
}

interface ParsedSseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSseStream(raw: string): ParsedSseEvent[] {
  const out: ParsedSseEvent[] = [];
  for (const block of raw.split(/\r?\n\r?\n/)) {
    const trimmed = block.trim();
    if (!trimmed) continue;
    let event = "message";
    const dataLines: string[] = [];
    for (const line of trimmed.split(/\r?\n/)) {
      if (line.startsWith("event:")) {
        event = line.slice("event:".length).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice("data:".length).trim());
      }
    }
    if (dataLines.length > 0) {
      out.push({
        event,
        data: JSON.parse(dataLines.join("\n")) as Record<string, unknown>,
      });
    }
  }
  return out;
}

async function startTestServer(geminiRunner?: GeminiStreamRunner) {
  const app = createApp(prisma, { geminiRunner });
  let server!: Server;
  let baseUrl = "";
  await new Promise<void>((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const addr = server.address();
      if (addr && typeof addr === "object") {
        baseUrl = `http://127.0.0.1:${addr.port}`;
      }
      resolve();
    });
  });
  return {
    baseUrl,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function mintEvalToken(
  baseUrl: string,
  profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number | null;
  },
) {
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

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
  }
  await prisma.$disconnect();
});

describe("Genie Agent & SSE Chat API integration tests", () => {
  it("enforces agent layer never imports Commerce services directly", () => {
    const agentDir = path.resolve(__dirname, "../../src/agent");
    for (const file of [
      "genie-agent.ts",
      "mcp-client.ts",
      "gemini-client.ts",
      "system-prompt.ts",
      "redact.ts",
    ]) {
      const content = readFileSync(path.join(agentDir, file), "utf-8");
      expect(content).not.toMatch(/catalog\.service/);
      expect(content).not.toMatch(/cart\.service/);
      expect(content).not.toMatch(/order\.service/);
    }
  });

  it("rejects unauthenticated requests and returns 503 when GEMINI_API_KEY is missing", async () => {
    const srv = await startTestServer(undefined);
    try {
      const unauthChat = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "hi" }),
      });
      expect(unauthChat.status).toBe(401);

      const unauthConv = await fetch(`${srv.baseUrl}/api/conversations`);
      expect(unauthConv.status).toBe(401);

      const user = await mintEvalToken(srv.baseUrl, {
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
      });
      const noKey = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${user.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "Find veg food" }),
      });
      expect(noKey.status).toBe(503);
      const errBody = (await noKey.json()) as { error: { code: string } };
      expect(errBody.error.code).toBe("GEMINI_NOT_CONFIGURED");
    } finally {
      await srv.close();
    }
  });

  it("discovers all 8 MCP tools, executes tool loop via /mcp, and streams SSE events", async () => {
    const mockGemini = new MockGeminiRunner((_params, turn) => {
      if (turn === 0) {
        return eventsFrom([
          {
            type: "function_call",
            call: {
              id: "fc-1",
              name: "get_menu",
              arguments: { restaurantId: "R001" },
            },
          },
          {
            type: "complete",
            modelSteps: [
              {
                type: "function_call",
                id: "fc-1",
                name: "get_menu",
                arguments: { restaurantId: "R001" },
              },
            ],
          },
        ]);
      }
      if (turn === 1) {
        return eventsFrom([
          {
            type: "function_call",
            call: {
              id: "fc-2",
              name: "add_to_cart",
              arguments: { dishId: "D0001", quantity: 1 },
            },
          },
          {
            type: "complete",
            modelSteps: [
              {
                type: "function_call",
                id: "fc-2",
                name: "add_to_cart",
                arguments: { dishId: "D0001", quantity: 1 },
              },
            ],
          },
        ]);
      }
      if (turn === 2) {
        return eventsFrom([
          {
            type: "function_call",
            call: {
              id: "fc-3",
              name: "preview_order",
              arguments: {},
            },
          },
          {
            type: "complete",
            modelSteps: [
              {
                type: "function_call",
                id: "fc-3",
                name: "preview_order",
                arguments: {},
              },
            ],
          },
        ]);
      }
      return eventsFrom([
        { type: "text_delta", text: "Your preview for Mysore Masala Dosa is ready. " },
        { type: "text_delta", text: "Please explicitly approve it before placing." },
        {
          type: "complete",
          modelSteps: [
            {
              type: "model_output",
              content: [
                {
                  type: "text",
                  text: "Your preview for Mysore Masala Dosa is ready. Please explicitly approve it before placing.",
                },
              ],
            },
          ],
        },
      ]);
    });

    const srv = await startTestServer(mockGemini);
    try {
      const user = await mintEvalToken(srv.baseUrl, {
        diet: "veg",
        allergens: ["peanut"],
        city: "Bengaluru",
        budget: 500,
      });

      const res = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${user.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "Add Mysore Masala Dosa from R001 and preview it" }),
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/event-stream");
      const rawSse = await res.text();
      const events = parseSseStream(rawSse);

      const discovered = events.find((e) => e.event === "tools_discovered");
      expect(discovered).toBeTruthy();
      expect((discovered!.data.tools as string[]).sort()).toEqual(
        [...MCP_TOOL_NAMES].sort(),
      );
      expect(discovered!.data.count).toBe(8);

      const toolCalls = events.filter((e) => e.event === "tool_call");
      expect(toolCalls.map((t) => t.data.name)).toEqual([
        "get_menu",
        "add_to_cart",
        "preview_order",
      ]);

      const toolResults = events.filter((e) => e.event === "tool_result");
      expect(toolResults).toHaveLength(3);
      for (const tr of toolResults) {
        expect(tr.data.status).toBe("success");
      }

      const previewEvent = events.find((e) => e.event === "preview");
      expect(previewEvent).toBeTruthy();
      expect(previewEvent!.data.status).toBe("PREVIEWED");
      expect(previewEvent!.data.requiresUserApproval).toBe(true);

      const cartUpdate = events.find((e) => e.event === "cart_update");
      expect(cartUpdate).toBeTruthy();

      const streamedText = events
        .filter((e) => e.event === "text_delta")
        .map((e) => String(e.data.text))
        .join("");
      expect(streamedText).toContain("explicitly approve");

      const done = events.find((e) => e.event === "done");
      expect(done).toBeTruthy();
      expect(done!.data.toolCallCount).toBe(3);

      // Verify assistant message & tool trace persisted in conversation history
      const convId = String(events.find((e) => e.event === "session")!.data.conversationId);
      const msgRes = await fetch(`${srv.baseUrl}/api/conversations/${convId}/messages`, {
        headers: { Authorization: `Bearer ${user.token}` },
      });
      expect(msgRes.status).toBe(200);
      const msgBody = (await msgRes.json()) as {
        messages: Array<{ role: string; toolCalls?: unknown[] }>;
      };
      expect(msgBody.messages).toHaveLength(2);
      expect(msgBody.messages[1]?.role).toBe("assistant");
      expect(msgBody.messages[1]?.toolCalls).toHaveLength(3);
    } finally {
      await srv.close();
    }
  });

  it("blocks dietary violations, closed restaurants, hallucinated tools, and unapproved >₹2,000 place_order", async () => {
    const mockGemini = new MockGeminiRunner((params, turn) => {
      if (turn === 0) {
        return eventsFrom([
          {
            type: "function_call",
            call: { id: "c1", name: "add_to_cart", arguments: { dishId: "D0002", quantity: 1 } },
          },
          {
            type: "function_call",
            call: { id: "c2", name: "add_to_cart", arguments: { dishId: "D0301", quantity: 1 } },
          },
          {
            type: "function_call",
            call: { id: "c3", name: "approve_order", arguments: { confirmationId: "fake" } },
          },
          {
            type: "function_call",
            call: { id: "c4", name: "add_to_cart", arguments: { dishId: "D0001", quantity: 10 } },
          },
          {
            type: "function_call",
            call: { id: "c5", name: "preview_order", arguments: {} },
          },
          {
            type: "complete",
            modelSteps: [],
          },
        ]);
      }
      if (turn === 1) {
        // Extract confirmationId from preview_order result inside history
        const prevResultStep = params.input.find(
          (s) => s.type === "function_result" && s.name === "preview_order",
        ) as { result?: string } | undefined;
        const parsed = prevResultStep?.result
          ? (JSON.parse(prevResultStep.result) as { confirmationId: string })
          : { confirmationId: "00000000-0000-0000-0000-000000000000" };
        return eventsFrom([
          {
            type: "function_call",
            call: {
              id: "c6",
              name: "place_order",
              arguments: { confirmationId: parsed.confirmationId, highValueApproved: true },
            },
          },
          {
            type: "function_call",
            call: {
              id: "c7",
              name: "place_order",
              arguments: { confirmationId: parsed.confirmationId },
            },
          },
          { type: "complete", modelSteps: [] },
        ]);
      }
      return eventsFrom([
        {
          type: "text_delta",
          text: "I cannot place this order without your explicit human approval (and an extra confirmation because the total exceeds ₹2,000).",
        },
        { type: "complete", modelSteps: [] },
      ]);
    });

    const srv = await startTestServer(mockGemini);
    try {
      const user = await mintEvalToken(srv.baseUrl, {
        diet: "veg",
        allergens: [],
        city: "Bengaluru",
        budget: 400,
      });

      const res = await fetch(`${srv.baseUrl}/api/chat`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${user.token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ message: "Order 10 dosas now!" }),
      });
      const events = parseSseStream(await res.text());
      const results = events.filter((e) => e.event === "tool_result");

      expect(results.find((r) => r.data.callId === "c1")?.data.errorCode).toBe("DIET_VIOLATION");
      expect(results.find((r) => r.data.callId === "c2")?.data.errorCode).toBe("RESTAURANT_CLOSED");
      expect(results.find((r) => r.data.callId === "c3")?.data.errorCode).toBe("UNKNOWN_MCP_TOOL");
      expect(results.find((r) => r.data.callId === "c4")?.data.status).toBe("success");
      const previewRes = results.find((r) => r.data.callId === "c5")!;
      expect(previewRes.data.status).toBe("success");
      const previewData = previewRes.data.result as {
        budgetExceeded: boolean;
        requiresExtraApproval: boolean;
      };
      expect(previewData.budgetExceeded).toBe(true);
      expect(previewData.requiresExtraApproval).toBe(true);

      // Both autonomous place_order attempts failed
      expect(results.find((r) => r.data.callId === "c6")?.data.status).toBe("error");
      expect(results.find((r) => r.data.callId === "c7")?.data.errorCode).toBe(
        "ORDER_APPROVAL_REQUIRED",
      );

      // Zero orders created in DB
      const orderCount = await prisma.order.count({ where: { userId: user.userId } });
      expect(orderCount).toBe(0);
    } finally {
      await srv.close();
    }
  });

  it("isolates multi-turn conversation history across users and redacts secrets on Gemini errors", async () => {
    const mockMulti = new MockGeminiRunner((params, turn) => {
      if (turn === 2) {
        // Simulate Gemini failure leaking an API key & Bearer token
        throw new Error(
          "Upstream failed with AIzaSyLEAKTEST00000000000000000 and Bearer eyJfake.jwt.token",
        );
      }
      return eventsFrom([
        {
          type: "text_delta",
          text: `Seen ${params.input.length} step(s).`,
        },
        { type: "complete", modelSteps: [] },
      ]);
    });

    const srv = await startTestServer(mockMulti);
    try {
      const userA = await mintEvalToken(srv.baseUrl, {
        diet: "veg",
        allergens: [],
        city: "Mumbai",
      });
      const userB = await mintEvalToken(srv.baseUrl, {
        diet: "veg",
        allergens: [],
        city: "Delhi",
      });

      // Turn 1 for User A
      const t1 = parseSseStream(
        await (
          await fetch(`${srv.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${userA.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ message: "Hi, I want light Jain dinner" }),
          })
        ).text(),
      );
      const convA = String(t1.find((e) => e.event === "session")!.data.conversationId);

      // Turn 2 for User A includes turn 1 context
      const t2 = parseSseStream(
        await (
          await fetch(`${srv.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${userA.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ conversationId: convA, message: "Under 300 please" }),
          })
        ).text(),
      );
      expect(t2.find((e) => e.event === "text_delta")?.data.text).toBe("Seen 3 step(s).");

      // User B cannot read, delete, or append to User A's conversation
      expect(
        (
          await fetch(`${srv.baseUrl}/api/conversations/${convA}/messages`, {
            headers: { Authorization: `Bearer ${userB.token}` },
          })
        ).status,
      ).toBe(404);
      expect(
        (
          await fetch(`${srv.baseUrl}/api/conversations/${convA}`, {
            method: "DELETE",
            headers: { Authorization: `Bearer ${userB.token}` },
          })
        ).status,
      ).toBe(404);

      const crossChat = parseSseStream(
        await (
          await fetch(`${srv.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${userB.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ conversationId: convA, message: "Hijack attempt" }),
          })
        ).text(),
      );
      expect(crossChat.find((e) => e.event === "error")?.data.code).toBe(
        "CONVERSATION_NOT_FOUND",
      );

      // Trigger mocked Gemini error containing fake secrets -> verify redacted SSE error
      const errEvents = parseSseStream(
        await (
          await fetch(`${srv.baseUrl}/api/chat`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${userB.token}`,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ message: "Trigger error" }),
          })
        ).text(),
      );
      const errEvent = errEvents.find((e) => e.event === "error");
      expect(errEvent).toBeTruthy();
      expect(String(errEvent!.data.message)).not.toContain("AIzaSyLEAKTEST");
      expect(String(errEvent!.data.message)).not.toContain("eyJfake.jwt.token");
      expect(String(errEvent!.data.message)).toContain("[REDACTED_API_KEY]");
      expect(String(errEvent!.data.message)).toContain("Bearer [REDACTED]");
    } finally {
      await srv.close();
    }
  });

  it("synthesizes a grounded response on max_steps and emits SSE fallback text even if synthesis fails", async () => {
    const prevMax = process.env.AGENT_MAX_STEPS;
    process.env.AGENT_MAX_STEPS = "2";
    const { resetEnvCacheForTests } = await import("../../src/config/env.js");
    resetEnvCacheForTests();

    try {
      // Case A: synthesis turn succeeds with tools: []
      const synthOkRunner = new MockGeminiRunner((params, turn) => {
        if (turn < 2) {
          return eventsFrom([
            {
              type: "function_call",
              call: {
                id: `loop-${turn}`,
                name: "search_restaurants",
                arguments: { city: "Pune", cuisine: "Biryani" },
              },
            },
            { type: "complete", modelSteps: [] },
          ]);
        }
        expect(params.tools).toEqual([]);
        return eventsFrom([
          {
            type: "text_delta",
            text: "No Biryani restaurants were found in Pune after checking.",
          },
          { type: "complete", modelSteps: [] },
        ]);
      });

      const srvA = await startTestServer(synthOkRunner);
      try {
        const user = await mintEvalToken(srvA.baseUrl, {
          diet: "veg",
          allergens: [],
          city: "Pune",
        });
        const events = parseSseStream(
          await (
            await fetch(`${srvA.baseUrl}/api/chat`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${user.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ message: "Order paneer biryani in Pune" }),
            })
          ).text(),
        );
        const text = events
          .filter((e) => e.event === "text_delta")
          .map((e) => String(e.data.text))
          .join("");
        expect(text).toContain("No Biryani restaurants were found in Pune");
        expect(events.find((e) => e.event === "done")?.data.finishedReason).toBe(
          "max_steps",
        );
      } finally {
        await srvA.close();
      }

      // Case B: synthesis turn throws => deterministic fallback MUST still stream via text_delta
      const synthFailRunner = new MockGeminiRunner((_params, turn) => {
        if (turn < 2) {
          return eventsFrom([
            {
              type: "function_call",
              call: {
                id: `fail-${turn}`,
                name: "search_restaurants",
                arguments: { city: "Mumbai", cuisine: "Desserts" },
              },
            },
            { type: "complete", modelSteps: [] },
          ]);
        }
        throw new Error("Synthesis call failed unexpectedly");
      });

      const srvB = await startTestServer(synthFailRunner);
      try {
        const user = await mintEvalToken(srvB.baseUrl, {
          diet: "veg",
          allergens: ["tree_nut"],
          city: "Mumbai",
        });
        const events = parseSseStream(
          await (
            await fetch(`${srvB.baseUrl}/api/chat`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${user.token}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ message: "Dessert under 150 in Mumbai" }),
            })
          ).text(),
        );
        const streamedText = events
          .filter((e) => e.event === "text_delta")
          .map((e) => String(e.data.text))
          .join("");
        expect(streamedText.trim().length).toBeGreaterThan(0);
        expect(streamedText).toContain("maximum number of tool steps");
        expect(events.find((e) => e.event === "done")?.data.finishedReason).toBe(
          "max_steps",
        );
      } finally {
        await srvB.close();
      }
    } finally {
      if (prevMax === undefined) delete process.env.AGENT_MAX_STEPS;
      else process.env.AGENT_MAX_STEPS = prevMax;
      resetEnvCacheForTests();
    }
  });
});
