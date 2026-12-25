import { type PrismaClient } from "@prisma/client";
import { Router, type Response } from "express";
import { z } from "zod";
import {
  GoogleGenAiRunner,
  type GeminiStreamRunner,
} from "../agent/gemini-client.js";
import { runGenieTurn, type GenieSseEvent } from "../agent/genie-agent.js";
import { getEnv } from "../config/env.js";
import { AppError } from "../lib/errors.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  createConversation,
  deleteConversation,
  getConversationWithMessages,
  listConversations,
} from "../services/conversation.service.js";

export interface ChatRouterOptions {
  geminiRunner?: GeminiStreamRunner;
  mcpServerUrl?: string;
}

const UuidSchema = z.string().uuid("Invalid conversation UUID.");

const CreateConversationSchema = z.object({
  title: z.string().min(1).max(120).optional(),
});

const ChatRequestSchema = z.object({
  message: z.string().trim().min(1, "Message cannot be empty.").max(2000),
  conversationId: z.string().uuid().optional(),
});

function writeSseEvent(res: Response, evt: GenieSseEvent) {
  if (res.writableEnded || res.destroyed) {
    return;
  }
  res.write(`event: ${evt.event}\n`);
  res.write(`data: ${JSON.stringify(evt.data)}\n\n`);
}

export function createConversationRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const result = await listConversations(prisma, req.user!.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/", requireAuth, async (req, res, next) => {
    try {
      const body = CreateConversationSchema.parse(req.body ?? {});
      const conversation = await createConversation(
        prisma,
        req.user!.id,
        body.title,
      );
      res.status(201).json({ conversation });
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/messages", requireAuth, async (req, res, next) => {
    try {
      const conversationId = UuidSchema.parse(req.params.id);
      const conversation = await getConversationWithMessages(
        prisma,
        req.user!.id,
        conversationId,
      );
      res.status(200).json({
        conversation: {
          id: conversation.id,
          title: conversation.title,
          createdAt: conversation.createdAt,
          updatedAt: conversation.updatedAt,
        },
        messages: conversation.messages,
      });
    } catch (err) {
      next(err);
    }
  });

  router.delete("/:id", requireAuth, async (req, res, next) => {
    try {
      const conversationId = UuidSchema.parse(req.params.id);
      const result = await deleteConversation(
        prisma,
        req.user!.id,
        conversationId,
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

export function createChatRouter(
  prisma: PrismaClient,
  options: ChatRouterOptions = {},
): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.post("/", requireAuth, async (req, res, next) => {
    let body: z.infer<typeof ChatRequestSchema>;
    try {
      body = ChatRequestSchema.parse(req.body);
    } catch (err) {
      next(err);
      return;
    }

    const env = getEnv();
    const authHeader = req.header("authorization") ?? "";
    const userBearerToken = authHeader.slice("Bearer ".length).trim();

    let geminiRunner: GeminiStreamRunner;
    try {
      if (options.geminiRunner) {
        geminiRunner = options.geminiRunner;
      } else {
        if (!env.GEMINI_API_KEY) {
          throw new AppError(
            503,
            "GEMINI_NOT_CONFIGURED",
            "GEMINI_API_KEY is not configured on the server.",
          );
        }
        geminiRunner = new GoogleGenAiRunner(env.GEMINI_API_KEY);
      }
    } catch (err) {
      next(err);
      return;
    }

    const resolvedPort = req.socket.localPort || env.PORT;
    const mcpServerUrl =
      options.mcpServerUrl ??
      env.MCP_SERVER_URL ??
      `http://127.0.0.1:${resolvedPort}/mcp`;

    // Configure SSE streaming headers
    res.status(200);
    res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
    res.setHeader("Cache-Control", "no-cache, no-transform");
    res.setHeader("Connection", "keep-alive");
    res.setHeader("X-Accel-Buffering", "no");
    res.flushHeaders();

    const abortController = new AbortController();
    const handleClientClose = () => {
      if (!res.writableEnded) {
        abortController.abort(new Error("Client disconnected."));
      }
    };
    res.on("close", handleClientClose);

    try {
      await runGenieTurn({
        prisma,
        user: req.user!,
        userBearerToken,
        conversationId: body.conversationId,
        userMessage: body.message,
        mcpServerUrl,
        geminiRunner,
        model: env.GEMINI_MODEL,
        maxSteps: env.AGENT_MAX_STEPS,
        requestTimeoutMs: env.AGENT_REQUEST_TIMEOUT_MS,
        mcpToolTimeoutMs: env.MCP_TOOL_TIMEOUT_MS,
        signal: abortController.signal,
        onEvent: (evt) => writeSseEvent(res, evt),
      });
    } finally {
      res.off("close", handleClientClose);
      if (!res.writableEnded && !res.destroyed) {
        res.end();
      }
    }
  });

  return router;
}
