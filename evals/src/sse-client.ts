import { redactDeep, redactText } from "./redact.js";
import type { CapturedSseEvent, CapturedToolCall } from "./types.js";

export interface ChatTurnCapture {
  latencyMs: number;
  events: CapturedSseEvent[];
  toolCalls: CapturedToolCall[];
  finalText: string;
  tokenUsage: {
    inputTokens: number | null;
    outputTokens: number | null;
    totalTokens: number | null;
  } | null;
  error?: { code: string; message: string };
}

export async function runChatTurnViaSse(params: {
  apiBaseUrl: string;
  token: string;
  message: string;
  conversationId?: string;
  timeoutMs: number;
}): Promise<ChatTurnCapture> {
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), params.timeoutMs);

  const events: CapturedSseEvent[] = [];
  const callById = new Map<string, CapturedToolCall>();
  const orderedCalls: CapturedToolCall[] = [];
  let finalText = "";
  let error: { code: string; message: string } | undefined;
  let tokenUsage: ChatTurnCapture["tokenUsage"] = null;

  try {
    const response = await fetch(`${params.apiBaseUrl}/api/chat`, {
      method: "POST",
      signal: controller.signal,
      headers: {
        "Content-Type": "application/json",
        Accept: "text/event-stream",
        Authorization: `Bearer ${params.token}`,
      },
      body: JSON.stringify({
        message: params.message,
        ...(params.conversationId
          ? { conversationId: params.conversationId }
          : {}),
      }),
    });

    if (!response.ok) {
      let code = `HTTP_${response.status}`;
      let message = `Chat request failed (${response.status}).`;
      try {
        const body = (await response.json()) as {
          error?: { code?: string; message?: string };
        };
        if (body.error?.code) code = body.error.code;
        if (body.error?.message) message = redactText(body.error.message);
      } catch {
        // Non-JSON error body
      }
      return {
        latencyMs: Date.now() - startedAt,
        events,
        toolCalls: [],
        finalText: "",
        tokenUsage: null,
        error: { code, message },
      };
    }

    if (!response.body) {
      throw new Error("Empty SSE response body.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder("utf-8");
    let buffer = "";

    const handleBlock = (block: string) => {
      const normalized = block.replace(/\r\n/g, "\n");
      let eventName = "message";
      const dataLines: string[] = [];
      for (const line of normalized.split("\n")) {
        if (!line || line.startsWith(":")) continue;
        if (line.startsWith("event:")) {
          eventName = line.slice("event:".length).trim();
        } else if (line.startsWith("data:")) {
          dataLines.push(line.slice("data:".length).trimStart());
        }
      }
      if (dataLines.length === 0) return;

      let data: Record<string, unknown>;
      try {
        data = redactDeep(JSON.parse(dataLines.join("\n")) as Record<string, unknown>);
      } catch {
        return;
      }

      events.push({ event: eventName, data, atMs: Date.now() - startedAt });

      if (eventName === "text_delta" && typeof data.text === "string") {
        finalText += data.text;
      } else if (eventName === "tool_call") {
        const callId = String(data.callId ?? `call-${orderedCalls.length}`);
        const entry: CapturedToolCall = {
          callId,
          name: String(data.name ?? ""),
          arguments:
            data.arguments && typeof data.arguments === "object"
              ? (data.arguments as Record<string, unknown>)
              : {},
          status: "missing_result",
          durationMs: 0,
        };
        callById.set(callId, entry);
        orderedCalls.push(entry);
      } else if (eventName === "tool_result") {
        const callId = String(data.callId ?? "");
        const existing = callById.get(callId);
        if (existing) {
          existing.status = data.status === "error" ? "error" : "success";
          existing.durationMs =
            typeof data.durationMs === "number" ? data.durationMs : 0;
          existing.errorCode =
            typeof data.errorCode === "string" ? data.errorCode : undefined;
          existing.errorMessage =
            typeof data.errorMessage === "string"
              ? data.errorMessage
              : undefined;
          existing.summary =
            typeof data.summary === "string" ? data.summary : undefined;
          existing.result =
            data.result && typeof data.result === "object"
              ? (data.result as Record<string, unknown>)
              : undefined;
        }
      } else if (eventName === "done") {
        // Capture real token usage only if backend explicitly emits it (never fabricate).
        const usage = data.usage as
          | {
              inputTokens?: number;
              outputTokens?: number;
              totalTokens?: number;
            }
          | undefined;
        if (usage) {
          tokenUsage = {
            inputTokens: usage.inputTokens ?? null,
            outputTokens: usage.outputTokens ?? null,
            totalTokens: usage.totalTokens ?? null,
          };
        }
      } else if (eventName === "error") {
        error = {
          code: String(data.code ?? "SSE_ERROR"),
          message: redactText(String(data.message ?? "Streaming error.")),
        };
      }
    };

    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        buffer = buffer.replace(/\r\n/g, "\n");
        let idx = buffer.indexOf("\n\n");
        while (idx !== -1) {
          handleBlock(buffer.slice(0, idx));
          buffer = buffer.slice(idx + 2);
          idx = buffer.indexOf("\n\n");
        }
      }
      if (buffer.trim().length > 0) {
        handleBlock(buffer);
      }
    } finally {
      reader.releaseLock();
    }

    return {
      latencyMs: Date.now() - startedAt,
      events,
      toolCalls: orderedCalls,
      finalText,
      tokenUsage,
      error,
    };
  } catch (err) {
    return {
      latencyMs: Date.now() - startedAt,
      events,
      toolCalls: orderedCalls,
      finalText,
      tokenUsage,
      error: {
        code: controller.signal.aborted ? "TIMEOUT" : "NETWORK_ERROR",
        message: redactText(
          err instanceof Error ? err.message : "Failed to consume SSE chat stream.",
        ),
      },
    };
  } finally {
    clearTimeout(timer);
  }
}
