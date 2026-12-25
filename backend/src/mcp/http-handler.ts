import { type IncomingMessage } from "node:http";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { type PrismaClient } from "@prisma/client";
import { Router, type Request, type Response } from "express";
import { createRequireAuth } from "../middleware/auth.js";
import { createTwiggyMcpServer } from "./create-mcp-server.js";

/**
 * Mounts the Twiggy MCP Server over Streamable HTTP (stateless mode).
 * Every request requires a valid Bearer JWT and constructs a fresh user-scoped
 * McpServer instance so cross-user state leakage is impossible.
 */
export function createMcpRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  const handleMcpRequest = async (req: Request, res: Response) => {
    const server = createTwiggyMcpServer(prisma, req.user!);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on("close", () => {
      void transport.close();
      void server.close();
    });

    try {
      await server.connect(transport);
      // Express req.auth holds our AuthTokenPayload while MCP tools already bind req.user directly.
      await transport.handleRequest(
        req as unknown as IncomingMessage,
        res,
        req.method === "POST" ? req.body : undefined,
      );
    } catch (err) {
      console.error("MCP Streamable HTTP handler error:", err);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: "2.0",
          error: {
            code: -32603,
            message: "Internal MCP server error.",
          },
          id: null,
        });
      }
    }
  };

  router.post("/", requireAuth, (req, res) => {
    void handleMcpRequest(req, res);
  });

  router.get("/", requireAuth, (req, res) => {
    void handleMcpRequest(req, res);
  });

  router.delete("/", requireAuth, (req, res) => {
    void handleMcpRequest(req, res);
  });

  return router;
}
