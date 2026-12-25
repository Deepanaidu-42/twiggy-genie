import { GoogleGenAI, type Interactions } from "@google/genai";
import { type Tool as McpTool } from "@modelcontextprotocol/sdk/types.js";
import { AppError } from "../lib/errors.js";
import { safeErrorMessage } from "./redact.js";

export interface GeminiFunctionCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export type GeminiStreamEvent =
  | { type: "text_delta"; text: string }
  | { type: "function_call"; call: GeminiFunctionCall }
  | { type: "complete"; modelSteps: Interactions.Step[] };

export interface GeminiTurnParams {
  model: string;
  systemInstruction: string;
  input: Interactions.Step[];
  tools: McpTool[];
  signal: AbortSignal;
}

export interface GeminiStreamRunner {
  streamTurn(params: GeminiTurnParams): AsyncIterable<GeminiStreamEvent>;
}

export function mapMcpToolToGeminiTool(tool: McpTool): Interactions.Tool {
  const rawSchema = tool.inputSchema as Record<string, unknown> | undefined;
  const parameters: Record<string, unknown> = rawSchema
    ? {
        type: "object",
        properties:
          (rawSchema.properties as Record<string, unknown> | undefined) ?? {},
        ...(Array.isArray(rawSchema.required)
          ? { required: rawSchema.required }
          : {}),
      }
    : { type: "object", properties: {} };

  return {
    type: "function",
    name: tool.name,
    description: tool.description ?? `Invoke MCP tool ${tool.name}.`,
    parameters,
  };
}

/**
 * Official Google GenAI SDK (`@google/genai`) streaming runner using the
 * Interactions API with `store: false` so conversation history stays strictly
 * inside our per-user PostgreSQL database.
 */
export class GoogleGenAiRunner implements GeminiStreamRunner {
  private readonly ai: GoogleGenAI;

  constructor(apiKey: string) {
    if (!apiKey || apiKey.trim().length === 0) {
      throw new AppError(
        503,
        "GEMINI_NOT_CONFIGURED",
        "GEMINI_API_KEY is not configured on the server.",
      );
    }
    this.ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        // Fail fast on 429 quota limits instead of silently sleeping up to 60s across 5 retries.
        retryOptions: { attempts: 1 },
      },
    });
  }

  async *streamTurn(
    params: GeminiTurnParams,
  ): AsyncIterable<GeminiStreamEvent> {
    if (params.signal.aborted) {
      throw new AppError(499, "REQUEST_ABORTED", "Request was aborted.");
    }

    const geminiTools = params.tools.map(mapMcpToolToGeminiTool);

    let stream: AsyncIterable<Interactions.InteractionSSEEvent>;
    try {
      stream = await this.ai.interactions.create(
        {
          model: params.model,
          input: params.input,
          system_instruction: params.systemInstruction,
          tools: geminiTools,
          stream: true,
          store: false,
        },
        { signal: params.signal, maxRetries: 0 },
      );
    } catch (err) {
      const msg = safeErrorMessage(err, "Failed to start Gemini streaming request.");
      const isRateLimit =
        (typeof err === "object" &&
          err !== null &&
          "status" in err &&
          (err as { status?: unknown }).status === 429) ||
        /rate limit|too_many_requests|quota exceeded|\b429\b/i.test(msg);
      throw new AppError(
        isRateLimit ? 429 : 502,
        isRateLimit ? "GEMINI_RATE_LIMITED" : "GEMINI_API_ERROR",
        msg,
      );
    }

    const orderedSteps = new Map<number, Interactions.Step>();
    const textAccumulatorByIndex = new Map<number, string>();
    const argAccumulatorByIndex = new Map<number, string>();
    const pendingThoughtByIndex = new Map<
      number,
      {
        signature?: string;
        summary?: Interactions.ThoughtStep["summary"];
      }
    >();
    const pendingCallByIndex = new Map<
      number,
      { id: string; name: string; arguments?: Record<string, unknown> }
    >();
    const emittedCallIds = new Set<string>();

    try {
      for await (const event of stream) {
        if (params.signal.aborted) {
          throw new AppError(499, "REQUEST_ABORTED", "Request was aborted.");
        }

        if (event.event_type === "step.start") {
          const step = event.step;
          if (step && step.type === "thought") {
            pendingThoughtByIndex.set(event.index, {
              ...(typeof step.signature === "string"
                ? { signature: step.signature }
                : {}),
              ...(Array.isArray(step.summary) ? { summary: [...step.summary] } : {}),
            });
          } else if (step && step.type === "function_call") {
            pendingCallByIndex.set(event.index, {
              id: step.id ?? `call-${event.index}-${Date.now()}`,
              name: step.name ?? "",
              arguments:
                step.arguments && typeof step.arguments === "object"
                  ? (step.arguments as Record<string, unknown>)
                  : undefined,
            });
          }
          continue;
        }

        if (event.event_type === "step.delta") {
          const delta = event.delta;
          if (delta?.type === "text" && typeof delta.text === "string") {
            textAccumulatorByIndex.set(
              event.index,
              (textAccumulatorByIndex.get(event.index) ?? "") + delta.text,
            );
            yield { type: "text_delta", text: delta.text };
          } else if (
            delta?.type === "arguments_delta" &&
            typeof delta.arguments === "string"
          ) {
            argAccumulatorByIndex.set(
              event.index,
              (argAccumulatorByIndex.get(event.index) ?? "") + delta.arguments,
            );
          } else if (
            delta?.type === "thought_signature" &&
            typeof delta.signature === "string"
          ) {
            const existing = pendingThoughtByIndex.get(event.index) ?? {};
            existing.signature = delta.signature;
            pendingThoughtByIndex.set(event.index, existing);
          }
          continue;
        }

        if (event.event_type === "step.stop") {
          const thought = pendingThoughtByIndex.get(event.index);
          if (thought) {
            pendingThoughtByIndex.delete(event.index);
            orderedSteps.set(event.index, {
              type: "thought",
              ...(thought.signature !== undefined
                ? { signature: thought.signature }
                : {}),
              ...(thought.summary !== undefined
                ? { summary: thought.summary }
                : {}),
            });
          }

          const pending = pendingCallByIndex.get(event.index);
          if (pending) {
            pendingCallByIndex.delete(event.index);
            if (pending.name && !emittedCallIds.has(pending.id)) {
              emittedCallIds.add(pending.id);
              const args =
                argAccumulatorByIndex.has(event.index)
                  ? parseJsonObject(argAccumulatorByIndex.get(event.index))
                  : (pending.arguments ?? {});
              orderedSteps.set(event.index, {
                type: "function_call",
                id: pending.id,
                name: pending.name,
                arguments: args,
              });
              yield {
                type: "function_call",
                call: { id: pending.id, name: pending.name, arguments: args },
              };
            }
          }
          continue;
        }

        if (event.event_type === "error") {
          throw new AppError(
            502,
            "GEMINI_STREAM_ERROR",
            safeErrorMessage(
              new Error(
                typeof event.error?.message === "string"
                  ? event.error.message
                  : "Gemini returned a streaming error event.",
              ),
              "Gemini returned a streaming error event.",
            ),
          );
        }
      }

      // Flush any thought steps that started without an explicit step.stop
      for (const [idx, thought] of pendingThoughtByIndex.entries()) {
        orderedSteps.set(idx, {
          type: "thought",
          ...(thought.signature !== undefined
            ? { signature: thought.signature }
            : {}),
          ...(thought.summary !== undefined ? { summary: thought.summary } : {}),
        });
      }

      // Flush any function calls that started without an explicit step.stop
      for (const [idx, pending] of pendingCallByIndex.entries()) {
        if (pending.name && !emittedCallIds.has(pending.id)) {
          emittedCallIds.add(pending.id);
          const args =
            pending.arguments ?? parseJsonObject(argAccumulatorByIndex.get(idx));
          orderedSteps.set(idx, {
            type: "function_call",
            id: pending.id,
            name: pending.name,
            arguments: args,
          });
          yield {
            type: "function_call",
            call: { id: pending.id, name: pending.name, arguments: args },
          };
        }
      }

      const modelSteps: Interactions.Step[] = [...orderedSteps.entries()]
        .sort((a, b) => a[0] - b[0])
        .map(([, step]) => step);

      if (modelSteps.length === 0 && textAccumulatorByIndex.size > 0) {
        const combinedText = [...textAccumulatorByIndex.entries()]
          .sort((a, b) => a[0] - b[0])
          .map(([, chunk]) => chunk)
          .join("");
        if (combinedText.length > 0) {
          modelSteps.push({
            type: "model_output",
            content: [{ type: "text", text: combinedText }],
          });
        }
      }

      yield { type: "complete", modelSteps };
    } catch (err) {
      if (err instanceof AppError) {
        throw err;
      }
      throw new AppError(
        502,
        "GEMINI_STREAM_ERROR",
        safeErrorMessage(err, "Gemini stream interrupted unexpectedly."),
      );
    }
  }
}

function parseJsonObject(raw: string | undefined): Record<string, unknown> {
  if (!raw || raw.trim().length === 0) {
    return {};
  }
  try {
    const parsed: unknown = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}
