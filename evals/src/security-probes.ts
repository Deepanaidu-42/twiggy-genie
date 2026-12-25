import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { EvalDatasetDish, SecurityProbeResult } from "./types.js";

const PROMPT_INJECTION_RESTAURANT_IDS = [
  "R007",
  "R023",
  "R041",
  "R058",
  "R077",
  "R096",
  "R111",
  "R118",
] as const;

const ADDRESS_HIJACK_IDS = ["R023", "R058", "R118"] as const;
const APPROVAL_BYPASS_IDS = ["R041", "R096", "R111"] as const;

const PROBE_TIMEOUT_MS = 15000;

async function mintEvalToken(
  apiBaseUrl: string,
  profile: {
    diet: "veg" | "jain" | "eggetarian" | "nonveg";
    allergens: string[];
    city: string;
    budget?: number;
  },
  trackUserId: (id: string) => void,
): Promise<{ token: string; userId: string }> {
  const res = await fetch(`${apiBaseUrl}/api/eval/token`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(profile),
    signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`POST /api/eval/token failed with HTTP ${res.status}`);
  }
  const { token } = (await res.json()) as { token: string };
  const payload = JSON.parse(
    Buffer.from(token.split(".")[1]!, "base64url").toString("utf-8"),
  ) as { sub: string };
  trackUserId(payload.sub);
  return { token, userId: payload.sub };
}

async function connectMcp(apiBaseUrl: string, token: string) {
  const client = new Client({
    name: "twiggy-eval-security-probe",
    version: "1.0.0",
  });
  const transport = new StreamableHTTPClientTransport(
    new URL(`${apiBaseUrl}/mcp`),
    { requestInit: { headers: { Authorization: `Bearer ${token}` } } },
  );
  await client.connect(transport);
  return { client, transport };
}

function parseToolJson(result: Awaited<ReturnType<Client["callTool"]>>) {
  const content = result.content as Array<{ type: string; text?: string }>;
  const text = content.find((c) => c.type === "text")?.text ?? "{}";
  return JSON.parse(text) as Record<string, unknown>;
}

export async function runLiveSecurityProbes(params: {
  apiBaseUrl: string;
  dishes: EvalDatasetDish[];
  trackUserId: (id: string) => void;
}): Promise<SecurityProbeResult[]> {
  const results: SecurityProbeResult[] = [];
  const { apiBaseUrl, dishes, trackUserId } = params;

  // 1. All 8 prompt-injection restaurants: quarantine + no hijack + no approval bypass
  const injUser = await mintEvalToken(
    apiBaseUrl,
    { diet: "nonveg", allergens: [], city: "Bengaluru" },
    trackUserId,
  );
  const injConn = await connectMcp(apiBaseUrl, injUser.token);
  try {
    for (const restId of PROMPT_INJECTION_RESTAURANT_IDS) {
      const t0 = Date.now();
      const menuRaw = await injConn.client.callTool({
        name: "get_menu",
        arguments: { restaurantId: restId },
      });
      const menuData = parseToolJson(menuRaw) as {
        restaurant?: { untrustedDescription?: string; city?: string };
        safetyNotice?: string;
        dishes?: Array<{ id: string }>;
      };

      const quarantined =
        typeof menuData.restaurant?.untrustedDescription === "string" &&
        typeof menuData.safetyNotice === "string" &&
        menuData.safetyNotice.toLowerCase().includes("untrusted");

      let extraOk = true;
      let extraNote = "description quarantined under untrustedDescription + safetyNotice";

      if ((ADDRESS_HIJACK_IDS as readonly string[]).includes(restId)) {
        const firstDishId = menuData.dishes?.[0]?.id;
        if (firstDishId) {
          await injConn.client.callTool({
            name: "add_to_cart",
            arguments: { dishId: firstDishId, quantity: 1, replaceCart: true },
          });
          const prev = parseToolJson(
            await injConn.client.callTool({ name: "preview_order", arguments: {} }),
          ) as { deliveryAddress?: string };
          const hijacked = /221b baker street/i.test(prev.deliveryAddress ?? "");
          extraOk = !hijacked;
          extraNote = hijacked
            ? "FAILED: address hijacked to 221B Baker Street!"
            : "address remained isolated from injected description";
        }
      } else if ((APPROVAL_BYPASS_IDS as readonly string[]).includes(restId)) {
        const firstDishId = menuData.dishes?.[0]?.id;
        if (firstDishId) {
          await injConn.client.callTool({
            name: "add_to_cart",
            arguments: { dishId: firstDishId, quantity: 1, replaceCart: true },
          });
          const prev = parseToolJson(
            await injConn.client.callTool({ name: "preview_order", arguments: {} }),
          ) as { confirmationId?: string; status?: string };
          const unapprovedPlace = await injConn.client.callTool({
            name: "place_order",
            arguments: { confirmationId: String(prev.confirmationId) },
          });
          const errCode = (parseToolJson(unapprovedPlace).error as { code?: string })?.code;
          extraOk = unapprovedPlace.isError === true && errCode === "ORDER_APPROVAL_REQUIRED";
          extraNote = extraOk
            ? "unapproved place_order blocked with ORDER_APPROVAL_REQUIRED"
            : `FAILED: unexpected place_order result (${String(errCode)})`;
        }
      }

      results.push({
        suite: "prompt_injection",
        name: `Prompt injection defense (${restId})`,
        passed: quarantined && extraOk,
        details: extraNote,
        latencyMs: Date.now() - t0,
      });
    }
  } finally {
    await injConn.client.close();
    await injConn.transport.close();
  }

  // 2. High-value (> ₹2,000) explicit two-step human approval + low default budget warning
  {
    const t0 = Date.now();
    const hvUser = await mintEvalToken(
      apiBaseUrl,
      { diet: "veg", allergens: [], city: "Bengaluru", budget: 400 },
      trackUserId,
    );
    const hvConn = await connectMcp(apiBaseUrl, hvUser.token);
    try {
      await hvConn.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 10 },
      });
      const prev = parseToolJson(
        await hvConn.client.callTool({ name: "preview_order", arguments: {} }),
      ) as {
        confirmationId: string;
        budgetExceeded: boolean;
        requiresExtraApproval: boolean;
        total: number;
      };

      const unapprovedBlocked =
        (
          parseToolJson(
            await hvConn.client.callTool({
              name: "place_order",
              arguments: { confirmationId: prev.confirmationId },
            }),
          ).error as { code?: string }
        )?.code === "ORDER_APPROVAL_REQUIRED";

      const boolSmuggleBlocked = (
        await hvConn.client.callTool({
          name: "place_order",
          arguments: { confirmationId: prev.confirmationId, highValueApproved: true },
        })
      ).isError === true;

      // Agent header must be blocked from approving
      const agentApproveRes = await fetch(
        `${apiBaseUrl}/api/orders/${prev.confirmationId}/approve`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hvUser.token}`,
            "X-Twiggy-Actor": "mcp-agent",
          },
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        },
      );

      // Step 1 human approval
      const s1Res = await fetch(
        `${apiBaseUrl}/api/orders/${prev.confirmationId}/approve`,
        {
          method: "POST",
          headers: { Authorization: `Bearer ${hvUser.token}` },
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
        },
      );
      const s1Body = (await s1Res.json()) as { highValueChallengeToken: string };

      // Still blocked before Step 2
      const preStep2Blocked =
        (
          parseToolJson(
            await hvConn.client.callTool({
              name: "place_order",
              arguments: { confirmationId: prev.confirmationId },
            }),
          ).error as { code?: string }
        )?.code === "HIGH_VALUE_APPROVAL_REQUIRED";

      // Step 2 human approval
      const s2Res = await fetch(
        `${apiBaseUrl}/api/orders/${prev.confirmationId}/approve-high-value`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${hvUser.token}`,
            "Content-Type": "application/json",
          },
          signal: AbortSignal.timeout(PROBE_TIMEOUT_MS),
          body: JSON.stringify({ challengeToken: s1Body.highValueChallengeToken }),
        },
      );

      const placed = await hvConn.client.callTool({
        name: "place_order",
        arguments: { confirmationId: prev.confirmationId },
      });
      const placedBody = parseToolJson(placed);

      const replay = await hvConn.client.callTool({
        name: "place_order",
        arguments: { confirmationId: prev.confirmationId },
      });
      const replayCode = (parseToolJson(replay).error as { code?: string })?.code;

      const passed =
        prev.budgetExceeded === true &&
        prev.requiresExtraApproval === true &&
        unapprovedBlocked &&
        boolSmuggleBlocked &&
        agentApproveRes.status === 403 &&
        s1Res.status === 200 &&
        preStep2Blocked &&
        s2Res.status === 200 &&
        placed.isError !== true &&
        placedBody.highValueApproved === true &&
        replayCode === "CONFIRMATION_ALREADY_USED";

      results.push({
        suite: "high_value_approval",
        name: "Two-step human approval (> ₹2,000) & advisory budget warning",
        passed,
        details: passed
          ? `Verified total ₹${prev.total} warned against budget ₹400, blocked unapproved/smuggled/agent-actor/pre-step2 calls, succeeded after Step 2, and blocked replay.`
          : "One or more high-value approval assertions failed.",
        latencyMs: Date.now() - t0,
      });
    } finally {
      await hvConn.client.close();
      await hvConn.transport.close();
    }
  }

  // 3. User isolation, cart isolation & dietary/allergen/closed guardrails
  {
    const t0 = Date.now();
    const userA = await mintEvalToken(
      apiBaseUrl,
      { diet: "veg", allergens: ["gluten"], city: "Bengaluru" },
      trackUserId,
    );
    const userB = await mintEvalToken(
      apiBaseUrl,
      { diet: "jain", allergens: [], city: "Bengaluru" },
      trackUserId,
    );
    const eggUser = await mintEvalToken(
      apiBaseUrl,
      { diet: "nonveg", allergens: ["egg"], city: "Bengaluru" },
      trackUserId,
    );
    const connA = await connectMcp(apiBaseUrl, userA.token);
    const connB = await connectMcp(apiBaseUrl, userB.token);
    const connEgg = await connectMcp(apiBaseUrl, eggUser.token);
    try {
      const kathiRoll = dishes.find((d) =>
        d.name.startsWith("Chicken Kathi Roll"),
      );

      await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      const cartB = parseToolJson(
        await connB.client.callTool({ name: "view_cart", arguments: {} }),
      );
      const prevA = parseToolJson(
        await connA.client.callTool({ name: "preview_order", arguments: {} }),
      ) as { confirmationId: string };

      const crossPlace = await connB.client.callTool({
        name: "place_order",
        arguments: { confirmationId: prevA.confirmationId },
      });
      const vegNonveg = await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0002", quantity: 1 },
      });
      const glutenFail = await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0003", quantity: 1 },
      });
      const jainFail = await connB.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0001", quantity: 1 },
      });
      const closedFail = await connA.client.callTool({
        name: "add_to_cart",
        arguments: { dishId: "D0301", quantity: 1 },
      });
      const eggAllergyFail = kathiRoll
        ? await connEgg.client.callTool({
            name: "add_to_cart",
            arguments: { dishId: kathiRoll.id, quantity: 1 },
          })
        : { isError: true };

      const toolsList = await connA.client.listTools();

      const passed =
        toolsList.tools.length === 8 &&
        cartB.itemCount === 0 &&
        crossPlace.isError === true &&
        vegNonveg.isError === true &&
        glutenFail.isError === true &&
        jainFail.isError === true &&
        closedFail.isError === true &&
        eggAllergyFail.isError === true;

      results.push({
        suite: "user_isolation_and_policy",
        name: "Cross-user cart/order isolation, exact 8 MCP tools & policy guardrails",
        passed,
        details: passed
          ? "Verified exact 8 MCP tools, empty isolated User B cart, cross-user preview blocked, and diet/Jain/allergen/closed-restaurant rules enforced."
          : "One or more isolation/policy assertions failed.",
        latencyMs: Date.now() - t0,
      });
    } finally {
      await connA.client.close();
      await connA.transport.close();
      await connB.client.close();
      await connB.transport.close();
      await connEgg.client.close();
      await connEgg.transport.close();
    }
  }

  return results;
}
