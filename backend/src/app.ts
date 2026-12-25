import cors from "cors";
import express from "express";
import helmet from "helmet";
import { type PrismaClient } from "@prisma/client";
import { getEnv } from "./config/env.js";
import { errorHandler, notFoundHandler } from "./middleware/error-handler.js";
import { type GeminiStreamRunner } from "./agent/gemini-client.js";
import { createAuthRouter } from "./routes/auth.routes.js";
import { createCartRouter } from "./routes/cart.routes.js";
import { createCatalogRouter } from "./routes/catalog.routes.js";
import {
  createChatRouter,
  createConversationRouter,
} from "./routes/chat.routes.js";
import { createEvalRouter } from "./routes/eval.routes.js";
import { createOrderRouter } from "./routes/order.routes.js";
import { createProfileRouter } from "./routes/profile.routes.js";
import { createMcpRouter } from "./mcp/http-handler.js";

export interface AppOptions {
  geminiRunner?: GeminiStreamRunner;
  mcpServerUrl?: string;
}

export function createApp(prisma: PrismaClient, options: AppOptions = {}) {
  const env = getEnv();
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

  app.get("/api/health", async (_req, res) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      res.status(200).json({ status: "ok", database: "connected" });
    } catch {
      res.status(503).json({ status: "error", database: "disconnected" });
    }
  });

  app.use("/api/auth", createAuthRouter(prisma));
  app.use("/api/eval", createEvalRouter(prisma));
  app.use("/api/profile", createProfileRouter(prisma));
  app.use("/api/restaurants", createCatalogRouter(prisma));
  app.use("/api/cart", createCartRouter(prisma));
  app.use("/api/orders", createOrderRouter(prisma));
  app.use("/api/conversations", createConversationRouter(prisma));
  app.use(
    "/api/chat",
    createChatRouter(prisma, {
      geminiRunner: options.geminiRunner,
      mcpServerUrl: options.mcpServerUrl,
    }),
  );
  app.use("/mcp", createMcpRouter(prisma));

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
