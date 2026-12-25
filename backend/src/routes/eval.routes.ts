import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { DIET_TYPES } from "../config/constants.js";
import { createEvalUserAndToken } from "../services/auth.service.js";

const EvalTokenRequestSchema = z.object({
  diet: z.enum(DIET_TYPES),
  allergens: z.array(z.string().min(1)).default([]),
  city: z.string().min(1).max(80),
  budget: z.number().int().positive().nullable().optional(),
});

export function createEvalRouter(prisma: PrismaClient): Router {
  const router = Router();

  /**
   * Mandatory automated evaluation contract:
   * POST /api/eval/token
   * Creates a fresh user per request with the supplied profile and returns { token }.
   */
  router.post("/token", async (req, res, next) => {
    try {
      const body = EvalTokenRequestSchema.parse(req.body);
      const { token } = await createEvalUserAndToken(prisma, body);
      res.status(200).json({ token });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
