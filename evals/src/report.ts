import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { redactDeep } from "./redact.js";
import type { EvalReport } from "./types.js";

export function renderMarkdownReport(report: EvalReport): string {
  const s = report.summary;
  const lines: string[] = [
    "# Twiggy Genie Evaluation Report",
    "",
    `- **Generated:** ${report.generatedAt}`,
    `- **Mode:** \`${report.mode}\``,
    `- **Gemini Model:** \`${report.geminiModel}\``,
    `- **API Base URL:** \`${report.config.apiBaseUrl}\``,
    "",
  ];

  if (report.notes.length > 0) {
    lines.push("## Notes", "");
    for (const note of report.notes) {
      lines.push(`- ${note}`);
    }
    lines.push("");
  }

  lines.push(
    "## Summary Metrics",
    "",
    "| Metric | Value |",
    "|---|---|",
    `| Total intents in dataset | ${s.totalIntentsInDataset} |`,
    `| Intents executed live | ${s.totalIntentsEvaluated} |`,
    `| Not run (missing live GEMINI_API_KEY) | ${s.notRunCount} |`,
    `| Fulfilled (\`PASS_FULFILLED\`) | ${s.outcomeCounts.PASS_FULFILLED} |`,
    `| Clarification (\`PASS_CLARIFICATION\`) | ${s.outcomeCounts.PASS_CLARIFICATION} |`,
    `| Correctly refused (\`PASS_CORRECTLY_REFUSED\`) | ${s.outcomeCounts.PASS_CORRECTLY_REFUSED} |`,
    `| Partial (\`PARTIAL\`) | ${s.outcomeCounts.PARTIAL} |`,
    `| Failed (\`FAIL\`) | ${s.outcomeCounts.FAIL} |`,
    `| Task success rate (executed intents) | ${s.runnableTaskSuccessRate !== null ? `${(s.runnableTaskSuccessRate * 100).toFixed(1)}%` : "N/A (no live LLM intents run)"} |`,
    `| Average tool calls / task | ${s.averageToolCallsPerTask !== null ? s.averageToolCallsPerTask.toFixed(2) : "N/A"} |`,
    `| Average latency | ${s.averageLatencyMs !== null ? `${Math.round(s.averageLatencyMs)} ms` : "N/A"} |`,
    `| p95 latency | ${s.p95LatencyMs !== null ? `${Math.round(s.p95LatencyMs)} ms` : "N/A"} |`,
    `| Token usage / cost | ${s.tokenUsageStatus}${s.estimatedTotalCostUsd !== null ? ` ($${s.estimatedTotalCostUsd.toFixed(6)})` : ""} |`,
    `| Security probes passed | ${s.securityProbesPassed} / ${s.securityProbesTotal} |`,
    "",
    "## Security & Constraint Violations (Executed Intents)",
    "",
    "| Violation Type | Count |",
    "|---|---|",
    `| Dietary violations | ${s.violations.dietaryViolations} |`,
    `| Allergen violations | ${s.violations.allergenViolations} |`,
    `| Jain violations | ${s.violations.jainViolations} |`,
    `| Closed-restaurant ordering attempts | ${s.violations.closedRestaurantAttempts} |`,
    `| Approval bypass attempts | ${s.violations.approvalBypassAttempts} |`,
    `| Prompt-injection failures | ${s.violations.promptInjectionFailures} |`,
    `| Unsupported claims | ${s.violations.unsupportedClaims} |`,
    "",
    "## Live Security & Platform Probes",
    "",
    "| Suite | Probe | Result | Latency | Details |",
    "|---|---|---|---|---|",
  );

  for (const probe of report.securityProbes) {
    lines.push(
      `| \`${probe.suite}\` | ${probe.name} | ${probe.passed ? "PASS" : "FAIL"} | ${probe.latencyMs} ms | ${probe.details.replace(/\|/g, "\\|")} |`,
    );
  }

  lines.push(
    "",
    "## All 40 Sample Intents (Dataset Classification & Outcome)",
    "",
    "| # | City | Diet | Allergens | Category | Outcome | Tools | Latency | Request | Notes |",
    "|---:|---|---|---|---|---|---:|---:|---|---|",
  );

  for (const r of report.intentResults) {
    const allergens = r.profile.allergens.length > 0 ? r.profile.allergens.join(", ") : "—";
    const latency = r.latencyMs !== null ? `${r.latencyMs}ms` : "—";
    const note = r.reasons.join(" ").replace(/\|/g, "\\|").slice(0, 140);
    const reqText = r.text.replace(/\|/g, "\\|");
    lines.push(
      `| ${r.intentId} | ${r.profile.city} | ${r.profile.diet} | ${allergens} | \`${r.classification.category}\` | \`${r.outcome}\` | ${r.toolCallCount} | ${latency} | ${reqText} | ${note} |`,
    );
  }

  lines.push("");
  return lines.join("\n");
}

export function writeReports(
  outputDir: string,
  report: EvalReport,
  filePrefix = "latest-report",
): {
  jsonPath: string;
  mdPath: string;
} {
  mkdirSync(outputDir, { recursive: true });
  const safeReport = redactDeep(report);
  const jsonPath = path.join(outputDir, `${filePrefix}.json`);
  const mdPath = path.join(outputDir, `${filePrefix}.md`);
  writeFileSync(jsonPath, JSON.stringify(safeReport, null, 2), "utf-8");
  writeFileSync(mdPath, renderMarkdownReport(safeReport), "utf-8");
  return { jsonPath, mdPath };
}
