export interface RetryDecision {
  action: "no_retry" | "retry_rpm" | "retry_network" | "stop_daily_quota";
  waitMs: number;
  reason: string;
}

export const MAX_RPM_RETRIES = 3;
export const MAX_TRANSIENT_NETWORK_RETRIES = 2;

export function parseRetryAfterMs(message: string): number | null {
  const match = message.match(
    /retry in\s+(?:(\d+)h)?(?:(\d+)m)?(?:(\d+(?:\.\d+)?)s)?/i,
  );
  if (!match) return null;
  const hours = Number(match[1] ?? 0);
  const mins = Number(match[2] ?? 0);
  const secs = Number(match[3] ?? 0);
  const totalSec = hours * 3600 + mins * 60 + secs;
  return totalSec > 0 ? Math.ceil(totalSec * 1000) : null;
}

export function isTransientNetworkError(error: {
  code: string;
  message: string;
}): boolean {
  if (error.code === "GEMINI_RATE_LIMITED") {
    return false;
  }
  return (
    error.code === "NETWORK_ERROR" ||
    /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|socket hang up|ENOTFOUND/i.test(
      error.message,
    )
  );
}

/**
 * Determines retry policy for evaluation calls:
 * - Daily 429 quota exhaustion -> STOP immediately (fail-fast).
 * - Per-minute 429 RPM limit -> bounded retry honoring Retry-After.
 * - Transient network errors (fetch failed / ECONNRESET / ETIMEDOUT) -> bounded short backoff.
 * - All other errors -> do not retry.
 */
export function decideEvalRetry(params: {
  error: { code: string; message: string } | undefined;
  rpmRetriesUsed: number;
  networkRetriesUsed: number;
}): RetryDecision {
  const { error, rpmRetriesUsed, networkRetriesUsed } = params;
  if (!error) {
    return { action: "no_retry", waitMs: 0, reason: "success" };
  }

  const isRateLimit =
    error.code === "GEMINI_RATE_LIMITED" ||
    /rate limit|too_many_requests|\b429\b/i.test(error.message);

  if (isRateLimit) {
    const isDailyLimit = /per day|daily/i.test(error.message);
    const retryAfterMs = parseRetryAfterMs(error.message);
    if (isDailyLimit || (retryAfterMs !== null && retryAfterMs > 90_000)) {
      return {
        action: "stop_daily_quota",
        waitMs: 0,
        reason: `${error.code}: ${error.message}`,
      };
    }
    if (rpmRetriesUsed < MAX_RPM_RETRIES) {
      const waitMs = Math.min(65_000, (retryAfterMs ?? 15_000) + 4_000);
      return {
        action: "retry_rpm",
        waitMs,
        reason: `Per-minute rate limit; waiting ${Math.round(waitMs / 1000)}s`,
      };
    }
    return {
      action: "no_retry",
      waitMs: 0,
      reason: "Exhausted max per-minute rate limit retries",
    };
  }

  if (isTransientNetworkError(error)) {
    if (networkRetriesUsed < MAX_TRANSIENT_NETWORK_RETRIES) {
      const waitMs = 5_000 * (networkRetriesUsed + 1); // 5s, then 10s
      return {
        action: "retry_network",
        waitMs,
        reason: `Transient network error (${error.code}); waiting ${Math.round(waitMs / 1000)}s`,
      };
    }
    return {
      action: "no_retry",
      waitMs: 0,
      reason: "Exhausted max transient network retries",
    };
  }

  return { action: "no_retry", waitMs: 0, reason: `Non-retryable error (${error.code})` };
}
