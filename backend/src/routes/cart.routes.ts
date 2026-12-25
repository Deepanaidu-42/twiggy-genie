import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { createRequireAuth } from "../middleware/auth.js";
import {
  addToCart,
  clearCart,
  getCart,
  removeCartItem,
  updateCartItemQuantity,
} from "../services/cart.service.js";

const AddItemSchema = z.object({
  dishId: z.string().min(1),
  quantity: z.number().int().min(1).max(50).default(1),
  replaceCart: z.boolean().optional(),
});

const UpdateItemSchema = z.object({
  quantity: z.number().int().min(0).max(50),
});

export function createCartRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const cart = await getCart(prisma, req.user!);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.post("/items", requireAuth, async (req, res, next) => {
    try {
      const body = AddItemSchema.parse(req.body);
      const result = await addToCart(prisma, req.user!, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.patch("/items/:dishId", requireAuth, async (req, res, next) => {
    try {
      const body = UpdateItemSchema.parse(req.body);
      const cart = await updateCartItemQuantity(
        prisma,
        req.user!,
        String(req.params.dishId),
        body.quantity,
      );
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/items/:dishId", requireAuth, async (req, res, next) => {
    try {
      const cart = await removeCartItem(
        prisma,
        req.user!,
        String(req.params.dishId),
      );
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  router.delete("/", requireAuth, async (req, res, next) => {
    try {
      const cart = await clearCart(prisma, req.user!);
      res.status(200).json(cart);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
