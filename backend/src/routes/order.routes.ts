import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { isManualAdvanceAllowed } from "../config/env.js";
import { AppError } from "../lib/errors.js";
import { createRequireAuth, requireHumanActor } from "../middleware/auth.js";
import {
  advanceOrderStatus,
  approveHighValuePreview,
  approvePreview,
  cancelOrder,
  getOrder,
  listOrders,
  placeOrder,
  previewOrder,
} from "../services/order.service.js";

const PreviewSchema = z.object({
  deliveryAddress: z.string().min(1).max(300).optional(),
  deliveryLat: z.number().finite().min(-90).max(90).optional(),
  deliveryLng: z.number().finite().min(-180).max(180).optional(),
});

const UuidSchema = z.string().uuid("Invalid UUID format.");

// Note: `.strict()` prevents clients/LLMs from smuggling approval booleans into place_order.
const PlaceOrderSchema = z
  .object({
    confirmationId: z.string().uuid("confirmationId must be a valid UUID."),
  })
  .strict();

const ApproveHighValueSchema = z
  .object({
    challengeToken: z.string().min(16, "Invalid challengeToken."),
  })
  .strict();

const CancelOrderSchema = z.object({
  reason: z.string().max(300).optional(),
});

const ApproveBodySchema = z
  .object({
    channel: z.enum(["GENIE_UI", "API_OUT_OF_BAND"]).optional(),
  })
  .optional();

export function createOrderRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.post("/preview", requireAuth, async (req, res, next) => {
    try {
      const body = PreviewSchema.parse(req.body ?? {});
      const preview = await previewOrder(prisma, req.user!, body);
      res.status(201).json(preview);
    } catch (err) {
      next(err);
    }
  });

  // Human-only Step 1 approval (blocked for mcp-agent actors)
  router.post(
    "/:confirmationId/approve",
    requireAuth,
    requireHumanActor,
    async (req, res, next) => {
      try {
        const confirmationId = UuidSchema.parse(req.params.confirmationId);
        const body = ApproveBodySchema.parse(req.body);
        const result = await approvePreview(
          prisma,
          req.user!,
          confirmationId,
          body?.channel ?? "API_OUT_OF_BAND",
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Human-only Step 2 approval for orders exceeding ₹2,000
  router.post(
    "/:confirmationId/approve-high-value",
    requireAuth,
    requireHumanActor,
    async (req, res, next) => {
      try {
        const confirmationId = UuidSchema.parse(req.params.confirmationId);
        const body = ApproveHighValueSchema.parse(req.body);
        const result = await approveHighValuePreview(
          prisma,
          req.user!,
          confirmationId,
          body.challengeToken,
        );
        res.status(200).json(result);
      } catch (err) {
        next(err);
      }
    },
  );

  // Place order strictly from an approved, unexpired, single-use confirmationId
  router.post("/", requireAuth, async (req, res, next) => {
    try {
      const body = PlaceOrderSchema.parse(req.body);
      const order = await placeOrder(prisma, req.user!, body.confirmationId);
      res.status(201).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const result = await listOrders(prisma, req.user!.id);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:orderId", requireAuth, async (req, res, next) => {
    try {
      const orderId = UuidSchema.parse(req.params.orderId);
      const order = await getOrder(prisma, req.user!.id, orderId);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.post("/:orderId/cancel", requireAuth, async (req, res, next) => {
    try {
      const orderId = UuidSchema.parse(req.params.orderId);
      const body = CancelOrderSchema.parse(req.body ?? {});
      const order = await cancelOrder(
        prisma,
        req.user!.id,
        orderId,
        body.reason,
      );
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  router.post("/:orderId/advance", requireAuth, async (req, res, next) => {
    try {
      if (!isManualAdvanceAllowed()) {
        throw new AppError(
          403,
          "MANUAL_ADVANCE_DISABLED",
          "Manual order advancement is disabled in this environment.",
        );
      }
      const orderId = UuidSchema.parse(req.params.orderId);
      const order = await advanceOrderStatus(prisma, orderId, req.user!.id);
      res.status(200).json(order);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
