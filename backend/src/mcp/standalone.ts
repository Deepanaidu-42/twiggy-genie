import cors from "cors";
import express from "express";
import helmet from "helmet";
import { getEnv } from "../config/env.js";
import { prisma } from "../db/client.js";
import { errorHandler, notFoundHandler } from "../middleware/error-handler.js";
import { createMcpRouter } from "./http-handler.js";

/**
 * Optional standalone MCP HTTP launcher sharing the exact same Commerce services
 * and auth middleware (no duplicated business logic).
 */
const env = getEnv();
const mcpPort = Number(process.env.MCP_PORT ?? 4100);

const app = express();
app.use(helmet());
app.use(
  cors({
    origin: env.CORS_ORIGIN === "*" ? true : env.CORS_ORIGIN.split(","),
    credentials: true,
    exposedHeaders: ["Mcp-Session-Id"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "Accept",
      "Mcp-Session-Id",
      "Last-Event-ID",
      "X-Twiggy-Actor",
    ],
  }),
);
app.use(express.json({ limit: "1mb" }));

app.get("/health", async (_req, res) => {
  try {
    await prisma.$queryRaw`SELECT 1`;
    res.status(200).json({ status: "ok", service: "twiggy-mcp", database: "connected" });
  } catch {
    res.status(503).json({ status: "error", service: "twiggy-mcp", database: "disconnected" });
  }
});

app.use("/mcp", createMcpRouter(prisma));
app.use(notFoundHandler);
app.use(errorHandler);

const server = app.listen(mcpPort, () => {
  console.log(`Twiggy MCP Server listening on http://localhost:${mcpPort}/mcp`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down Twiggy MCP Server...`);
  server.close(async () => {
    await prisma.$disconnect();
    process.exit(0);
  });
}

process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGTERM", () => void shutdown("SIGTERM"));
