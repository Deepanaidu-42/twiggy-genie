/**
 * Redacts API keys, Bearer tokens, and configured secrets before logging or
 * returning error messages to SSE clients.
 */
export function redactSecrets(input: string): string {
  let output = input;

  // Redact explicit configured secrets if present
  const envSecrets = [
    process.env.GEMINI_API_KEY,
    process.env.GOOGLE_API_KEY,
    process.env.JWT_SECRET,
    process.env.DATABASE_URL,
  ];
  for (const secret of envSecrets) {
    if (secret && secret.length >= 6) {
      output = output.split(secret).join("[REDACTED]");
    }
  }

  // Redact Bearer JWTs, Google API keys (AIza... and AQ....), and Postgres URLs by pattern
  output = output.replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, "Bearer [REDACTED]");
  output = output.replace(/\bAIza[0-9A-Za-z\-_]{20,}\b/g, "[REDACTED_API_KEY]");
  output = output.replace(/\bAQ\.[0-9A-Za-z\-_]{10,}\b/g, "[REDACTED_API_KEY]");
  output = output.replace(/postgresql:\/\/[^\s'"]+/gi, "[REDACTED_DB_URL]");
  return output;
}

export function safeErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim().length > 0) {
    return redactSecrets(err.message);
  }
  return fallback;
}
