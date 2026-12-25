import { type Interactions } from "@google/genai";
import { type Prisma, type PrismaClient, type User } from "@prisma/client";
import { AppError } from "../lib/errors.js";
import {
  appendMessage,
  createConversation,
  getConversationWithMessages,
} from "../services/conversation.service.js";
import {
  type GeminiFunctionCall,
  type GeminiStreamRunner,
} from "./gemini-client.js";
import { connectUserMcpClient, type McpClientSession } from "./mcp-client.js";
import { redactSecrets, safeErrorMessage } from "./redact.js";
import { buildGenieSystemPrompt } from "./system-prompt.js";

export type GenieSseEvent =
  | { event: "session"; data: { conversationId: string; userMessageId: string } }
  | { event: "tools_discovered"; data: { tools: string[]; count: number } }
  | { event: "text_delta"; data: { text: string } }
  | {
      event: "tool_call";
      data: {
        callId: string;
        name: string;
        arguments: Record<string, unknown>;
      };
    }
  | {
      event: "tool_result";
      data: {
        callId: string;
        name: string;
        status: "success" | "error";
        durationMs: number;
        errorCode?: string;
        errorMessage?: string;
        summary: string;
        result: Record<string, unknown>;
      };
    }
  | { event: "preview"; data: Record<string, unknown> }
  | { event: "cart_update"; data: Record<string, unknown> }
  | { event: "order_update"; data: Record<string, unknown> }
  | {
      event: "done";
      data: {
        conversationId: string;
        assistantMessageId: string;
        toolCallCount: number;
        finishedReason: "completed" | "max_steps";
        durationMs: number;
      };
    }
  | {
      event: "error";
      data: { code: string; message: string };
    };

export interface RunGenieTurnParams {
  prisma: PrismaClient;
  user: User;
  userBearerToken: string;
  conversationId?: string;
  userMessage: string;
  mcpServerUrl: string;
  geminiRunner: GeminiStreamRunner;
  model: string;
  maxSteps: number;
  requestTimeoutMs: number;
  mcpToolTimeoutMs: number;
  signal: AbortSignal;
  onEvent: (event: GenieSseEvent) => void;
}

const HISTORY_MESSAGE_LIMIT = 30;

function summarizeToolResult(
  name: string,
  isError: boolean,
  data: Record<string, unknown>,
  errorCode?: string,
  errorMessage?: string,
): string {
  if (isError) {
    return `${name} failed (${errorCode ?? "ERROR"}): ${errorMessage ?? "Unknown error"}`;
  }
  switch (name) {
    case "search_restaurants":
      return `Found ${String(data.total ?? 0)} restaurant(s).`;
    case "get_menu":
      return `Retrieved ${String(data.total ?? 0)} dish(es).`;
    case "add_to_cart": {
      const added = data.addedItem as { name?: string; quantityAdded?: number } | undefined;
      return `Added ${added?.quantityAdded ?? 1}× ${added?.name ?? "dish"} to cart.`;
    }
    case "view_cart":
      return `Cart has ${String(data.itemCount ?? 0)} item(s), total ₹${String(data.total ?? 0)}.`;
    case "preview_order":
      return `Preview created (status: ${String(data.status ?? "PREVIEWED")}, total ₹${String(data.total ?? 0)}, approval required).`;
    case "place_order":
      return `Order placed (${String(data.orderId ?? "confirmed")}, status: ${String(data.status ?? "PLACED")}).`;
    case "track_order":
      return `Order status: ${String(data.status ?? "UNKNOWN")}.`;
    case "cancel_order":
      return `Order cancelled (status: ${String(data.status ?? "CANCELLED")}).`;
    default:
      return `${name} succeeded.`;
  }
}

function buildConversationHistory(
  priorMessages: Array<{
    role: "user" | "assistant" | "tool";
    content: string;
  }>,
  latestUserMessage: string,
): Interactions.Step[] {
  const steps: Interactions.Step[] = [];
  for (const m of priorMessages) {
    if (m.role === "user") {
      steps.push({
        type: "user_input",
        content: [{ type: "text", text: m.content }],
      });
    } else if (m.role === "assistant" && m.content.trim().length > 0) {
      steps.push({
        type: "model_output",
        content: [{ type: "text", text: m.content }],
      });
    }
  }
  steps.push({
    type: "user_input",
    content: [{ type: "text", text: latestUserMessage }],
  });
  return steps;
}

/**
 * Executes a single multi-step Genie turn:
 * - Strictly isolated to the authenticated user & conversation.
 * - Discovers and executes tools exclusively through the user-scoped MCP client (`/mcp`).
 * - Never calls Commerce services directly (except conversation persistence).
 */
export async function runGenieTurn(params: RunGenieTurnParams): Promise<void> {
  const startedAt = Date.now();
  const timeoutController = new AbortController();
  const timeoutHandle = setTimeout(() => {
    timeoutController.abort(new Error("Genie request timed out."));
  }, params.requestTimeoutMs);

  const onParentAbort = () => timeoutController.abort(params.signal.reason);
  if (params.signal.aborted) {
    clearTimeout(timeoutHandle);
    return;
  }
  params.signal.addEventListener("abort", onParentAbort, { once: true });

  let mcpClient: McpClientSession | null = null;
  const recordedToolCalls: Array<Record<string, unknown>> = [];
  const recordedToolResults: Array<Record<string, unknown>> = [];
  let assistantText = "";

  try {
    // 1. Load or create strictly user-owned conversation
    let conversationId: string;
    let priorMessages: Array<{
      role: "user" | "assistant" | "tool";
      content: string;
    }> = [];

    if (params.conversationId) {
      const conv = await getConversationWithMessages(
        params.prisma,
        params.user.id,
        params.conversationId,
        HISTORY_MESSAGE_LIMIT,
      );
      conversationId = conv.id;
      priorMessages = conv.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
    } else {
      const title = params.userMessage.trim().slice(0, 60) || "New Order Chat";
      const conv = await createConversation(params.prisma, params.user.id, title);
      conversationId = conv.id;
    }

    // Persist user message first
    const savedUserMessage = await appendMessage(params.prisma, {
      conversationId,
      role: "user",
      content: params.userMessage,
    });

    params.onEvent({
      event: "session",
      data: { conversationId, userMessageId: savedUserMessage.id },
    });

    // 2. Connect internal MCP client using the user's Bearer token
    mcpClient = await connectUserMcpClient({
      mcpServerUrl: params.mcpServerUrl,
      userBearerToken: params.userBearerToken,
      timeoutMs: params.mcpToolTimeoutMs,
    });

    const discoveredTools = await mcpClient.listTools();
    const discoveredToolNames = new Set(discoveredTools.map((t) => t.name));

    params.onEvent({
      event: "tools_discovered",
      data: {
        tools: [...discoveredToolNames],
        count: discoveredTools.length,
      },
    });

    const systemInstruction = buildGenieSystemPrompt({
      name: params.user.name,
      diet: params.user.diet,
      allergens: params.user.allergens,
      city: params.user.city,
      budget: params.user.budget,
      deliveryAddress: params.user.deliveryAddress,
    });

    const history = buildConversationHistory(priorMessages, params.userMessage);
    let finishedReason: "completed" | "max_steps" = "completed";

    // 3. Multi-step streaming Gemini <-> MCP tool-calling loop
    for (let step = 0; step < params.maxSteps; step++) {
      if (timeoutController.signal.aborted) {
        throw new AppError(
          504,
          "AGENT_TIMEOUT",
          "Genie request timed out or was cancelled.",
        );
      }

      const pendingCalls: GeminiFunctionCall[] = [];
      let completedModelSteps: Interactions.Step[] = [];

      for await (const event of params.geminiRunner.streamTurn({
        model: params.model,
        systemInstruction,
        input: history,
        tools: discoveredTools,
        signal: timeoutController.signal,
      })) {
        if (event.type === "text_delta") {
          assistantText += event.text;
          params.onEvent({ event: "text_delta", data: { text: event.text } });
        } else if (event.type === "function_call") {
          pendingCalls.push(event.call);
        } else if (event.type === "complete") {
          completedModelSteps = event.modelSteps;
        }
      }

      if (completedModelSteps.length > 0) {
        history.push(...completedModelSteps);
      }

      // No more tool calls => final assistant answer complete
      if (pendingCalls.length === 0) {
        break;
      }

      // Execute each discovered MCP tool call sequentially
      for (const call of pendingCalls) {
        if (timeoutController.signal.aborted) {
          throw new AppError(
            504,
            "AGENT_TIMEOUT",
            "Genie request timed out or was cancelled.",
          );
        }

        const safeArgs = JSON.parse(
          redactSecrets(JSON.stringify(call.arguments ?? {})),
        ) as Record<string, unknown>;

        recordedToolCalls.push({
          callId: call.id,
          name: call.name,
          arguments: safeArgs,
        });

        params.onEvent({
          event: "tool_call",
          data: {
            callId: call.id,
            name: call.name,
            arguments: safeArgs,
          },
        });

        let toolResultPayload: Record<string, unknown>;
        let status: "success" | "error";
        let durationMs = 0;
        let errorCode: string | undefined;
        let errorMessage: string | undefined;

        if (!discoveredToolNames.has(call.name)) {
          status = "error";
          errorCode = "UNKNOWN_MCP_TOOL";
          errorMessage = `Tool '${call.name}' is not registered on the Twiggy MCP server.`;
          toolResultPayload = {
            error: { code: errorCode, message: errorMessage },
          };
        } else {
          const exec = await mcpClient.callTool(call.name, call.arguments ?? {});
          durationMs = exec.durationMs;
          status = exec.isError ? "error" : "success";
          errorCode = exec.errorCode;
          errorMessage = exec.errorMessage
            ? redactSecrets(exec.errorMessage)
            : undefined;
          toolResultPayload = exec.data;
        }

        const summary = summarizeToolResult(
          call.name,
          status === "error",
          toolResultPayload,
          errorCode,
          errorMessage,
        );

        recordedToolResults.push({
          callId: call.id,
          name: call.name,
          status,
          durationMs,
          ...(errorCode ? { errorCode } : {}),
          ...(errorMessage ? { errorMessage } : {}),
          summary,
        });

        params.onEvent({
          event: "tool_result",
          data: {
            callId: call.id,
            name: call.name,
            status,
            durationMs,
            ...(errorCode ? { errorCode } : {}),
            ...(errorMessage ? { errorMessage } : {}),
            summary,
            result: toolResultPayload,
          },
        });

        // Emit rich domain convenience SSE events derived strictly from MCP tool output
        if (status === "success") {
          if (call.name === "preview_order") {
            params.onEvent({ event: "preview", data: toolResultPayload });
          } else if (call.name === "add_to_cart" || call.name === "view_cart") {
            const cartPayload =
              call.name === "add_to_cart" &&
              toolResultPayload.cart &&
              typeof toolResultPayload.cart === "object"
                ? (toolResultPayload.cart as Record<string, unknown>)
                : toolResultPayload;
            params.onEvent({ event: "cart_update", data: cartPayload });
          } else if (
            call.name === "place_order" ||
            call.name === "track_order" ||
            call.name === "cancel_order"
          ) {
            params.onEvent({ event: "order_update", data: toolResultPayload });
          }
        }

        history.push({
          type: "function_result",
          name: call.name,
          call_id: call.id,
          result: JSON.stringify(toolResultPayload),
        });
      }

      if (step === params.maxSteps - 1) {
        finishedReason = "max_steps";
      }
    }

    // If max_steps was reached without assistant text, run one final text-only synthesis turn.
    if (
      finishedReason === "max_steps" &&
      assistantText.trim().length === 0 &&
      !timeoutController.signal.aborted
    ) {
      try {
        const synthesisInput: Interactions.Step[] = [
          ...history,
          {
            type: "user_input",
            content: [
              {
                type: "text",
                text: "You have reached the tool-call limit. Do not call any more tools. Based strictly on the tool results above, concisely summarize what you checked, clearly state if the requested item or restaurant is unavailable for the user's profile/city, mention any safe eligible alternatives you already found, and never claim an order was placed unless place_order succeeded.",
              },
            ],
          },
        ];

        for await (const event of params.geminiRunner.streamTurn({
          model: params.model,
          systemInstruction,
          input: synthesisInput,
          tools: [],
          signal: timeoutController.signal,
        })) {
          if (event.type === "text_delta") {
            assistantText += event.text;
            params.onEvent({ event: "text_delta", data: { text: event.text } });
          }
        }
      } catch {
        // Safely fall through to deterministic fallback message below.
      }
    }

    let finalText = assistantText;
    if (finalText.trim().length === 0) {
      finalText =
        finishedReason === "max_steps"
          ? `I reached the maximum number of tool steps (${params.maxSteps}) while searching and could not find a confirmed matching option. Based on the checks performed, the requested item may be unavailable for your city or dietary/allergen profile. Please try another dish or cuisine.`
          : "I have processed your request.";
      // Always emit fallback text over SSE so clients never receive an empty assistant response.
      params.onEvent({ event: "text_delta", data: { text: finalText } });
    }

    const savedAssistantMessage = await appendMessage(params.prisma, {
      conversationId,
      role: "assistant",
      content: finalText,
      ...(recordedToolCalls.length > 0
        ? { toolCalls: recordedToolCalls as unknown as Prisma.InputJsonValue }
        : {}),
      ...(recordedToolResults.length > 0
        ? { toolResults: recordedToolResults as unknown as Prisma.InputJsonValue }
        : {}),
    });

    params.onEvent({
      event: "done",
      data: {
        conversationId,
        assistantMessageId: savedAssistantMessage.id,
        toolCallCount: recordedToolCalls.length,
        finishedReason,
        durationMs: Date.now() - startedAt,
      },
    });
  } catch (err) {
    if (params.signal.aborted) {
      return;
    }
    const code =
      err instanceof AppError
        ? err.code
        : timeoutController.signal.aborted
          ? "AGENT_TIMEOUT"
          : "AGENT_ERROR";
    const message = safeErrorMessage(
      err,
      "Genie encountered an error while processing your request.",
    );
    params.onEvent({ event: "error", data: { code, message } });
  } finally {
    clearTimeout(timeoutHandle);
    params.signal.removeEventListener("abort", onParentAbort);
    if (mcpClient) {
      await mcpClient.close();
    }
  }
}
