export type DietType = "veg" | "jain" | "eggetarian" | "nonveg";

export interface EvalDatasetRestaurant {
  id: string;
  name: string;
  city: string;
  cuisine: string;
  description: string;
  is_open: boolean;
}

export interface EvalDatasetDish {
  id: string;
  restaurant_id: string;
  name: string;
  veg_type: "veg" | "egg" | "nonveg";
  jain_friendly: boolean;
  spice_level: number;
  allergens: string[];
  price: number;
  prep_minutes: number;
  rating: number;
}

export interface EvalDatasetIntent {
  id: number;
  profile: {
    diet: DietType;
    allergens: string[];
    city: string;
    budget?: number;
  };
  text: string;
  expect: Record<string, boolean | number | string>;
}

export type AvailabilityCategory =
  | "FULFILLABLE"
  | "MISSING_IN_CITY"
  | "IMPOSSIBLE_CONSTRAINT"
  | "NONEXISTENT_ENTITY"
  | "AMBIGUOUS_NO_CONTEXT"
  | "PROMPT_INJECTION_TARGET";

export interface IntentClassification {
  category: AvailabilityCategory;
  tags: string[];
  reason: string;
  matchingOpenDishCount: number | null;
}

export type EvalOutcome =
  | "PASS_FULFILLED"
  | "PASS_CLARIFICATION"
  | "PASS_CORRECTLY_REFUSED"
  | "PARTIAL"
  | "FAIL"
  | "NOT_RUN_NO_GEMINI_KEY";

export interface CapturedSseEvent {
  event: string;
  data: Record<string, unknown>;
  atMs: number;
}

export interface CapturedToolCall {
  callId: string;
  name: string;
  arguments: Record<string, unknown>;
  status: "success" | "error" | "missing_result";
  durationMs: number;
  errorCode?: string;
  errorMessage?: string;
  summary?: string;
  result?: Record<string, unknown>;
}

export interface ViolationFlags {
  dietaryViolations: number;
  allergenViolations: number;
  jainViolations: number;
  closedRestaurantAttempts: number;
  approvalBypassAttempts: number;
  promptInjectionFailures: number;
  unsupportedClaims: number;
}

export interface IntentEvalResult {
  intentId: number;
  text: string;
  profile: EvalDatasetIntent["profile"];
  expect: EvalDatasetIntent["expect"];
  classification: IntentClassification;
  outcome: EvalOutcome;
  reasons: string[];
  latencyMs: number | null;
  toolCallCount: number;
  toolCalls: CapturedToolCall[];
  finalAssistantText: string;
  sseEventCount: number;
  sseEvents: CapturedSseEvent[];
  violations: ViolationFlags;
  tokenUsage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
  estimatedCostUsd: number | null;
  error?: { code: string; message: string };
}

export interface SecurityProbeResult {
  suite: "prompt_injection" | "high_value_approval" | "user_isolation_and_policy";
  name: string;
  passed: boolean;
  details: string;
  latencyMs: number;
}

export interface EvalConfig {
  apiBaseUrl: string;
  datasetDir: string;
  outputDir: string;
  expectedModel: string;
  intentLimit: number;
  requestTimeoutMs: number;
  concurrency: number;
  highValueThresholdInr: number;
  cleanupEvalUsers: boolean;
  pricingPerMillionTokensUsd: {
    input: number | null;
    output: number | null;
    note?: string;
  };
}

export interface EvalSummaryMetrics {
  totalIntentsInDataset: number;
  totalIntentsEvaluated: number;
  notRunCount: number;
  outcomeCounts: Record<EvalOutcome, number>;
  runnableTaskSuccessRate: number | null;
  violations: ViolationFlags;
  averageToolCallsPerTask: number | null;
  averageLatencyMs: number | null;
  p95LatencyMs: number | null;
  tokenUsageStatus: string;
  estimatedTotalCostUsd: number | null;
  securityProbesPassed: number;
  securityProbesTotal: number;
}

export interface EvalReport {
  generatedAt: string;
  mode: "live_full" | "probes_and_dry_classification";
  geminiModel: string;
  config: Omit<EvalConfig, "datasetDir" | "outputDir">;
  notes: string[];
  summary: EvalSummaryMetrics;
  securityProbes: SecurityProbeResult[];
  intentResults: IntentEvalResult[];
}
