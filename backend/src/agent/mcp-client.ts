import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { type Tool } from "@modelcontextprotocol/sdk/types.js";
import { safeErrorMessage } from "./redact.js";

export interface McpToolExecutionResult {
  toolName: string;
  isError: boolean;
  data: Record<string, unknown>;
  errorCode?: string;
  errorMessage?: string;
  durationMs: number;
}

export interface McpClientSession {
  listTools(): Promise<Tool[]>;
  callTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<McpToolExecutionResult>;
  close(): Promise<void>;
}

/**
 * Internal MCP client connecting to Twiggy's own Streamable HTTP `/mcp` server
 * using the authenticated user's Bearer token plus `X-Twiggy-Actor: mcp-agent`
 * so human-only approval endpoints remain unreachable from the AI agent.
 */
export async function connectUserMcpClient(params: {
  mcpServerUrl: string;
  userBearerToken: string;
  timeoutMs: number;
}): Promise<McpClientSession> {
  const client = new Client({
    name: "twiggy-genie-agent",
    version: "1.0.0",
  });

  const transport = new StreamableHTTPClientTransport(
    new URL(params.mcpServerUrl),
    {
      requestInit: {
        headers: {
          Authorization: `Bearer ${params.userBearerToken}`,
          "X-Twiggy-Actor": "mcp-agent",
        },
      },
    },
  );

  await client.connect(transport);

  return {
    async listTools(): Promise<Tool[]> {
      const response = await client.listTools(undefined, {
        timeout: params.timeoutMs,
      });
      return response.tools;
    },

    async callTool(
      name: string,
      args: Record<string, unknown>,
    ): Promise<McpToolExecutionResult> {
      const start = Date.now();
      try {
        const result = await client.callTool(
          { name, arguments: args },
          undefined,
          { timeout: params.timeoutMs },
        );
        const durationMs = Date.now() - start;

        let parsed: Record<string, unknown> = {};
        if (
          result.structuredContent &&
          typeof result.structuredContent === "object"
        ) {
          parsed = result.structuredContent as Record<string, unknown>;
        } else if (Array.isArray(result.content)) {
          const textItem = result.content.find(
            (item): item is { type: "text"; text: string } =>
              typeof item === "object" &&
              item !== null &&
              "type" in item &&
              item.type === "text" &&
              "text" in item &&
              typeof item.text === "string",
          );
          if (textItem) {
            try {
              const maybeObj: unknown = JSON.parse(textItem.text);
              parsed =
                maybeObj && typeof maybeObj === "object"
                  ? (maybeObj as Record<string, unknown>)
                  : { text: textItem.text };
            } catch {
              parsed = { text: textItem.text };
            }
          }
        }

        if (result.isError) {
          const errObj =
            parsed.error && typeof parsed.error === "object"
              ? (parsed.error as { code?: unknown; message?: unknown })
              : undefined;
          return {
            toolName: name,
            isError: true,
            data: parsed,
            errorCode:
              typeof errObj?.code === "string" ? errObj.code : "MCP_TOOL_ERROR",
            errorMessage:
              typeof errObj?.message === "string"
                ? errObj.message
                : typeof parsed.text === "string"
                  ? parsed.text
                  : `Tool '${name}' failed.`,
            durationMs,
          };
        }

        return {
          toolName: name,
          isError: false,
          data: parsed,
          durationMs,
        };
      } catch (err) {
        const durationMs = Date.now() - start;
        const message = safeErrorMessage(
          err,
          `MCP tool '${name}' failed or timed out.`,
        );
        return {
          toolName: name,
          isError: true,
          data: {
            error: {
              code: "MCP_TRANSPORT_ERROR",
              message,
            },
          },
          errorCode: "MCP_TRANSPORT_ERROR",
          errorMessage: message,
          durationMs,
        };
      }
    },

    async close(): Promise<void> {
      try {
        await client.close();
      } catch {
        // Ignore close errors during cleanup
      }
      try {
        await transport.close();
      } catch {
        // Ignore transport close errors during cleanup
      }
    },
  };
}
