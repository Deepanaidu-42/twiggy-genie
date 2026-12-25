import "dotenv/config";
import { z } from "zod";

const EnvSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().min(1).max(65535).default(4000),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  JWT_SECRET: z
    .string()
    .min(16, "JWT_SECRET must be at least 16 characters long"),
  JWT_EXPIRES_IN: z.string().min(1).default("24h"),
  CORS_ORIGIN: z.string().default("*"),
  CONFIRMATION_TTL_MINUTES: z.coerce.number().int().min(1).max(60).default(10),
  DELIVERY_FEE_INR: z.coerce.number().int().min(0).default(40),
  TAX_RATE: z.coerce.number().min(0).max(0.5).default(0.05),
  ORDER_SIM_INTERVAL_MS: z.coerce.number().int().min(0).default(15000),
  ENABLE_MANUAL_ADVANCE: z
    .enum(["true", "false"])
    .optional()
    .transform((v) => v === "true"),
  // Phase 4: Genie Agent (Gemini + internal MCP client)
  GEMINI_API_KEY: z.string().min(1).optional(),
  GEMINI_MODEL: z.string().min(1).default("gemini-helium"),
  MCP_SERVER_URL: z.string().url().optional(),
  AGENT_MAX_STEPS: z.coerce.number().int().min(1).max(15).default(8),
  AGENT_REQUEST_TIMEOUT_MS: z.coerce.number().int().min(1000).max(120000).default(45000),
  MCP_TOOL_TIMEOUT_MS: z.coerce.number().int().min(500).max(60000).default(15000),
});

export type AppEnv = z.infer<typeof EnvSchema>;

let cachedEnv: AppEnv | null = null;

export function getEnv(): AppEnv {
  if (cachedEnv) {
    return cachedEnv;
  }
  const parsed = EnvSchema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues
      .map((i) => `${i.path.join(".")}: ${i.message}`)
      .join("; ");
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  cachedEnv = parsed.data;
  return cachedEnv;
}

export function resetEnvCacheForTests(): void {
  cachedEnv = null;
}

export function isManualAdvanceAllowed(env: AppEnv = getEnv()): boolean {
  if (env.ENABLE_MANUAL_ADVANCE !== undefined) {
    return env.ENABLE_MANUAL_ADVANCE || env.NODE_ENV !== "production";
  }
  return env.NODE_ENV !== "production";
}
