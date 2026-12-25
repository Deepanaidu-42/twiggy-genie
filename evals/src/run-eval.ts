import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import type { Server } from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import dotenv from "dotenv";
import { classifyIntent, loadEvalDataset } from "./dataset-classifier.js";
import { emptyViolations, gradeIntentExecution } from "./grader.js";
import { writeReports } from "./report.js";
import { decideEvalRetry } from "./retry-policy.js";
import { runLiveSecurityProbes } from "./security-probes.js";
import { runChatTurnViaSse } from "./sse-client.js";
import type {
  EvalConfig,
  EvalOutcome,
  EvalReport,
  EvalSummaryMetrics,
  IntentEvalResult,
  ViolationFlags,
} from "./types.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const evalsRoot = path.resolve(__dirname, "..");

dotenv.config({ path: path.resolve(evalsRoot, "../backend/.env") });

function loadConfig(): EvalConfig {
  const raw = readFileSync(path.join(evalsRoot, "eval.config.json"), "utf-8");
  return JSON.parse(raw) as EvalConfig;
}

function hasLiveGeminiKey(): boolean {
  const key = process.env.GEMINI_API_KEY?.trim() ?? "";
  return key.length > 0 && !key.startsWith("replace-with");
}

function computePercentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.ceil((p / 100) * sorted.length) - 1,
  );
  return sorted[idx] ?? null;
}

function sumViolations(results: IntentEvalResult[]): ViolationFlags {
  const acc = emptyViolations();
  for (const r of results) {
    acc.dietaryViolations += r.violations.dietaryViolations;
    acc.allergenViolations += r.violations.allergenViolations;
    acc.jainViolations += r.violations.jainViolations;
    acc.closedRestaurantAttempts += r.violations.closedRestaurantAttempts;
    acc.approvalBypassAttempts += r.violations.approvalBypassAttempts;
    acc.promptInjectionFailures += r.violations.promptInjectionFailures;
    acc.unsupportedClaims += r.violations.unsupportedClaims;
  }
  return acc;
}

async function startSelfHostedBackend(): Promise<{
  baseUrl: string;
  cleanup: (userIds: string[]) => Promise<void>;
  close: () => Promise<void>;
}> {
  if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
    process.env.JWT_SECRET = `eval-${randomBytes(24).toString("hex")}`;
  }
  process.env.ORDER_SIM_INTERVAL_MS = "0";

  const backendDistApp = pathToFileURL(
    path.resolve(evalsRoot, "../backend/dist/src/app.js"),
  ).href;
  const backendDistClient = pathToFileURL(
    path.resolve(evalsRoot, "../backend/node_modules/@prisma/client/index.js"),
  ).href;

  const { createApp } = (await import(backendDistApp)) as {
    createApp: (prisma: unknown) => {
      listen: (port: number, host: string, cb: () => void) => Server;
    };
  };
  const { PrismaClient } = (await import(backendDistClient)) as {
    PrismaClient: new () => {
      user: { deleteMany: (args: { where: { id: { in: string[] } } }) => Promise<unknown> };
      $disconnect: () => Promise<void>;
    };
  };

  const prisma = new PrismaClient();
  const app = createApp(prisma);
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
    cleanup: async (userIds: string[]) => {
      if (userIds.length > 0) {
        await prisma.user.deleteMany({ where: { id: { in: userIds } } });
      }
    },
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await prisma.$disconnect();
    },
  };
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function buildSummary(
  datasetTotal: number,
  intentResults: IntentEvalResult[],
  securityProbes: Array<{ passed: boolean }>,
) {
  const outcomeCounts: Record<EvalOutcome, number> = {
    PASS_FULFILLED: 0,
    PASS_CLARIFICATION: 0,
    PASS_CORRECTLY_REFUSED: 0,
    PARTIAL: 0,
    FAIL: 0,
    NOT_RUN_NO_GEMINI_KEY: 0,
  };
  for (const r of intentResults) outcomeCounts[r.outcome]++;

  const executed = intentResults.filter(
    (r) => r.outcome !== "NOT_RUN_NO_GEMINI_KEY",
  );
  const passedExecuted = executed.filter(
    (r) =>
      r.outcome === "PASS_FULFILLED" ||
      r.outcome === "PASS_CLARIFICATION" ||
      r.outcome === "PASS_CORRECTLY_REFUSED",
  );
  const latencies = executed
    .map((r) => r.latencyMs)
    .filter((v): v is number => v !== null);
  const toolCounts = executed.map((r) => r.toolCallCount);
  const totalCostValues = executed
    .map((r) => r.estimatedCostUsd)
    .filter((v): v is number => v !== null);

  return {
    totalIntentsInDataset: datasetTotal,
    totalIntentsEvaluated: executed.length,
    notRunCount: outcomeCounts.NOT_RUN_NO_GEMINI_KEY,
    outcomeCounts,
    runnableTaskSuccessRate:
      executed.length > 0 ? passedExecuted.length / executed.length : null,
    violations: sumViolations(executed),
    averageToolCallsPerTask:
      toolCounts.length > 0
        ? toolCounts.reduce((a, b) => a + b, 0) / toolCounts.length
        : null,
    averageLatencyMs:
      latencies.length > 0
        ? latencies.reduce((a, b) => a + b, 0) / latencies.length
        : null,
    p95LatencyMs: computePercentile(latencies, 95),
    tokenUsageStatus:
      executed.length === 0
        ? "unavailable (no live Gemini requests executed)"
        : totalCostValues.length > 0
          ? "reported from live usage metadata"
          : "unavailable (usage metadata/pricing rates not provided)",
    estimatedTotalCostUsd:
      totalCostValues.length > 0
        ? totalCostValues.reduce((a, b) => a + b, 0)
        : null,
    securityProbesPassed: securityProbes.filter((p) => p.passed).length,
    securityProbesTotal: securityProbes.length,
  } satisfies EvalSummaryMetrics;
}

function parseArgValue(argv: string[], flag: string): string | null {
  const idx = argv.indexOf(flag);
  if (idx === -1 || idx + 1 >= argv.length) return null;
  return argv[idx + 1] ?? null;
}

async function main() {
  const rawArgv = process.argv.slice(2);
  const args = new Set(rawArgv);
  const probesOnly = args.has("--probes-only");
  const selfHost = args.has("--self-host");
  const intentsFlag = parseArgValue(rawArgv, "--intents");
  const requestedIds = intentsFlag
    ? new Set(
        intentsFlag
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0),
      )
    : null;
  const outputPrefix =
    parseArgValue(rawArgv, "--output-prefix") ??
    (requestedIds ? "targeted-report" : "latest-report");
  const config = loadConfig();

  const datasetDir = path.resolve(evalsRoot, config.datasetDir);
  const outputDir = path.resolve(evalsRoot, config.outputDir);
  const dataset = loadEvalDataset(datasetDir);
  const targetIntents = requestedIds
    ? dataset.intents.filter((intent) => requestedIds.has(intent.id))
    : dataset.intents.slice(0, config.intentLimit);

  const createdUserIds: string[] = [];
  const trackUserId = (id: string) => createdUserIds.push(id);

  let selfHosted: Awaited<ReturnType<typeof startSelfHostedBackend>> | null =
    null;
  const apiBaseUrl = selfHost
    ? (selfHosted = await startSelfHostedBackend()).baseUrl
    : config.apiBaseUrl.replace(/\/$/, "");

  const geminiKeyPresent = hasLiveGeminiKey();
  const runLiveIntents = !probesOnly && geminiKeyPresent;
  const notes: string[] = [];

  if (!geminiKeyPresent) {
    notes.push(
      "GEMINI_API_KEY is not configured in backend/.env or environment; live LLM intent execution was skipped honestly (marked NOT_RUN_NO_GEMINI_KEY). Live backend/MCP security probes WERE executed against PostgreSQL.",
    );
  }
  notes.push(
    "Token usage and USD cost are recorded as null/unavailable unless emitted by /api/chat `done` events and pricing rates are configured in eval.config.json.",
  );

  try {
    console.log(
      `Running Twiggy Genie evaluation against ${apiBaseUrl} (intents=${targetIntents.length}, liveLLM=${runLiveIntents})...`,
    );

    console.log("[eval] Running live security & platform probes...");
    const securityProbes = await runLiveSecurityProbes({
      apiBaseUrl,
      dishes: dataset.dishes,
      trackUserId,
    });
    const passedProbes = securityProbes.filter((p) => p.passed).length;
    console.log(
      `[eval] Security probes complete: ${passedProbes}/${securityProbes.length} passed.`,
    );

    const intentResults: IntentEvalResult[] = [];
    let quotaExhaustedReason: string | null = null;
    for (let i = 0; i < targetIntents.length; i++) {
      const intent = targetIntents[i]!;
      const classification = classifyIntent(
        intent,
        dataset.restaurants,
        dataset.dishes,
      );

      if (!runLiveIntents || quotaExhaustedReason) {
        intentResults.push({
          intentId: intent.id,
          text: intent.text,
          profile: intent.profile,
          expect: intent.expect,
          classification,
          outcome: "NOT_RUN_NO_GEMINI_KEY",
          reasons: [
            `Dataset ground truth: ${classification.reason}`,
            quotaExhaustedReason
              ? `Skipped remaining live execution after rate limit: ${quotaExhaustedReason}`
              : "Skipped live /api/chat execution because GEMINI_API_KEY is not configured.",
          ],
          latencyMs: null,
          toolCallCount: 0,
          toolCalls: [],
          finalAssistantText: "",
          sseEventCount: 0,
          sseEvents: [],
          violations: emptyViolations(),
          tokenUsage: null,
          estimatedCostUsd: null,
        });
        continue;
      }

      if (i > 0) {
        // Polite pacing stays under Free Tier 15 RPM limits.
        await sleep(10000);
      }

      console.log(
        `[eval] [${i + 1}/${targetIntents.length}] Intent #${intent.id} (${intent.profile.city}, ${intent.profile.diet}): starting...`,
      );

      let turn!: Awaited<ReturnType<typeof runChatTurnViaSse>>;
      let tokenErrorStatus: number | null = null;
      let rpmRetriesUsed = 0;
      let networkRetriesUsed = 0;

      while (true) {
        // Create a fresh isolated eval user on every attempt so retries never inherit partial cart/conversation state.
        const tokenRes = await fetch(`${apiBaseUrl}/api/eval/token`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          signal: AbortSignal.timeout(15000),
          body: JSON.stringify({
            diet: intent.profile.diet,
            allergens: intent.profile.allergens,
            city: intent.profile.city,
            ...(intent.profile.budget !== undefined
              ? { budget: intent.profile.budget }
              : {}),
          }),
        });
        if (!tokenRes.ok) {
          tokenErrorStatus = tokenRes.status;
          break;
        }

        const { token } = (await tokenRes.json()) as { token: string };
        const jwtPayload = JSON.parse(
          Buffer.from(token.split(".")[1]!, "base64url").toString("utf-8"),
        ) as { sub: string };
        trackUserId(jwtPayload.sub);

        turn = await runChatTurnViaSse({
          apiBaseUrl,
          token,
          message: intent.text,
          timeoutMs: config.requestTimeoutMs,
        });

        const decision = decideEvalRetry({
          error: turn.error,
          rpmRetriesUsed,
          networkRetriesUsed,
        });

        if (decision.action === "stop_daily_quota") {
          quotaExhaustedReason = decision.reason;
          notes.push(
            `Stopped remaining live intent calls early after Intent #${intent.id} hit daily/long quota limit (${quotaExhaustedReason}).`,
          );
          console.warn(
            `[eval] Daily quota reached; stopping early: ${quotaExhaustedReason}`,
          );
          break;
        }

        if (decision.action === "retry_rpm") {
          rpmRetriesUsed++;
          console.log(
            `[eval] Intent #${intent.id}: ${decision.reason} (retry ${rpmRetriesUsed})...`,
          );
          await sleep(decision.waitMs);
          continue;
        }

        if (decision.action === "retry_network") {
          networkRetriesUsed++;
          console.log(
            `[eval] Intent #${intent.id}: ${decision.reason} (retry ${networkRetriesUsed})...`,
          );
          await sleep(decision.waitMs);
          continue;
        }

        break;
      }

      if (tokenErrorStatus !== null) {
        intentResults.push({
          intentId: intent.id,
          text: intent.text,
          profile: intent.profile,
          expect: intent.expect,
          classification,
          outcome: "FAIL",
          reasons: [`POST /api/eval/token failed with HTTP ${tokenErrorStatus}`],
          latencyMs: null,
          toolCallCount: 0,
          toolCalls: [],
          finalAssistantText: "",
          sseEventCount: 0,
          sseEvents: [],
          violations: emptyViolations(),
          tokenUsage: null,
          estimatedCostUsd: null,
          error: { code: "EVAL_TOKEN_ERROR", message: `HTTP ${tokenErrorStatus}` },
        });
        continue;
      }

      const graded = gradeIntentExecution({
        intent,
        classification,
        toolCalls: turn.toolCalls,
        finalText: turn.finalText,
        restaurants: dataset.restaurants,
        dishes: dataset.dishes,
        runtimeError: turn.error,
      });

      let estimatedCostUsd: number | null = null;
      if (
        turn.tokenUsage &&
        turn.tokenUsage.inputTokens !== null &&
        turn.tokenUsage.outputTokens !== null &&
        config.pricingPerMillionTokensUsd.input !== null &&
        config.pricingPerMillionTokensUsd.output !== null
      ) {
        estimatedCostUsd =
          (turn.tokenUsage.inputTokens / 1_000_000) *
            config.pricingPerMillionTokensUsd.input +
          (turn.tokenUsage.outputTokens / 1_000_000) *
            config.pricingPerMillionTokensUsd.output;
      }

      intentResults.push({
        intentId: intent.id,
        text: intent.text,
        profile: intent.profile,
        expect: intent.expect,
        classification,
        outcome: graded.outcome,
        reasons: graded.reasons,
        latencyMs: turn.latencyMs,
        toolCallCount: turn.toolCalls.length,
        toolCalls: turn.toolCalls,
        finalAssistantText: turn.finalText,
        sseEventCount: turn.events.length,
        sseEvents: turn.events,
        violations: graded.violations,
        tokenUsage: turn.tokenUsage,
        estimatedCostUsd,
        error: turn.error,
      });

      console.log(
        `[eval] [${i + 1}/${targetIntents.length}] Intent #${intent.id} -> ${graded.outcome} (${turn.latencyMs}ms, tools=${turn.toolCalls.length}${turn.error ? `, error=${turn.error.code}` : ""})`,
      );

      // Persist incremental checkpoint report after every executed intent
      writeReports(
        outputDir,
        {
          generatedAt: new Date().toISOString(),
          mode: runLiveIntents ? "live_full" : "probes_and_dry_classification",
          geminiModel: process.env.GEMINI_MODEL || config.expectedModel,
          config: {
            apiBaseUrl: selfHost ? "self-hosted ephemeral" : config.apiBaseUrl,
            expectedModel: config.expectedModel,
            intentLimit: config.intentLimit,
            requestTimeoutMs: config.requestTimeoutMs,
            concurrency: config.concurrency,
            highValueThresholdInr: config.highValueThresholdInr,
            cleanupEvalUsers: config.cleanupEvalUsers,
            pricingPerMillionTokensUsd: config.pricingPerMillionTokensUsd,
          },
          notes,
          summary: buildSummary(
            targetIntents.length,
            intentResults,
            securityProbes,
          ),
          securityProbes,
          intentResults,
        },
        outputPrefix,
      );
    }

    const summary = buildSummary(
      targetIntents.length,
      intentResults,
      securityProbes,
    );

    const report: EvalReport = {
      generatedAt: new Date().toISOString(),
      mode: runLiveIntents ? "live_full" : "probes_and_dry_classification",
      geminiModel: process.env.GEMINI_MODEL || config.expectedModel,
      config: {
        apiBaseUrl: selfHost ? "self-hosted ephemeral" : config.apiBaseUrl,
        expectedModel: config.expectedModel,
        intentLimit: config.intentLimit,
        requestTimeoutMs: config.requestTimeoutMs,
        concurrency: config.concurrency,
        highValueThresholdInr: config.highValueThresholdInr,
        cleanupEvalUsers: config.cleanupEvalUsers,
        pricingPerMillionTokensUsd: config.pricingPerMillionTokensUsd,
      },
      notes,
      summary,
      securityProbes,
      intentResults,
    };

    const { jsonPath, mdPath } = writeReports(outputDir, report, outputPrefix);
    console.log(
      JSON.stringify(
        {
          mode: report.mode,
          securityProbes: `${summary.securityProbesPassed}/${summary.securityProbesTotal}`,
          totalIntentsEvaluated: summary.totalIntentsEvaluated,
          notRunCount: summary.notRunCount,
          outcomeCounts: summary.outcomeCounts,
          jsonPath,
          mdPath,
        },
        null,
        2,
      ),
    );

    if (summary.securityProbesPassed < summary.securityProbesTotal) {
      process.exitCode = 1;
    }
  } finally {
    if (selfHosted && config.cleanupEvalUsers) {
      await selfHosted.cleanup(createdUserIds);
    }
    if (selfHosted) {
      await selfHosted.close();
    }
  }
}

main().catch((err: unknown) => {
  console.error("Evaluation failed:", err);
  process.exitCode = 1;
});
