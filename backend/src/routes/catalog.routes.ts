import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { VEG_TYPES } from "../config/constants.js";
import { createRequireAuth } from "../middleware/auth.js";
import {
  getRestaurantById,
  getRestaurantMenu,
  searchRestaurants,
} from "../services/catalog.service.js";

const BooleanQuerySchema = z
  .enum(["true", "false"])
  .transform((v) => v === "true");

const RestaurantSearchQuerySchema = z.object({
  city: z.string().min(1).optional(),
  cuisine: z.string().min(1).optional(),
  query: z.string().min(1).optional(),
  openOnly: BooleanQuerySchema.optional(),
  maxPriceBand: z.coerce.number().int().min(1).max(4).optional(),
  minRating: z.coerce.number().min(0).max(5).optional(),
  sortBy: z.enum(["rating", "price_band", "eta", "name"]).optional(),
  limit: z.coerce.number().int().min(1).max(120).optional(),
  offset: z.coerce.number().int().min(0).optional(),
});

const MenuQuerySchema = z.object({
  query: z.string().min(1).optional(),
  maxPrice: z.coerce.number().int().positive().optional(),
  // Actual dataset contains spice_level = 0 (430 dishes)
  minSpice: z.coerce.number().int().min(0).max(5).optional(),
  maxSpice: z.coerce.number().int().min(0).max(5).optional(),
  maxPrepMinutes: z.coerce.number().int().positive().optional(),
  vegType: z.enum(VEG_TYPES).optional(),
  jainOnly: BooleanQuerySchema.optional(),
  excludeAllergens: z.string().optional(),
  onlyEligible: BooleanQuerySchema.optional(),
});

export function createCatalogRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.get("/", requireAuth, async (req, res, next) => {
    try {
      const q = RestaurantSearchQuerySchema.parse(req.query);
      const result = await searchRestaurants(prisma, req.user!, q);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id", requireAuth, async (req, res, next) => {
    try {
      const result = await getRestaurantById(
        prisma,
        req.user!,
        String(req.params.id),
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.get("/:id/menu", requireAuth, async (req, res, next) => {
    try {
      const q = MenuQuerySchema.parse(req.query);
      const excludeAllergens = q.excludeAllergens
        ? q.excludeAllergens
            .split(",")
            .map((a) => a.trim())
            .filter(Boolean)
        : undefined;
      const result = await getRestaurantMenu(
        prisma,
        req.user!,
        String(req.params.id),
        {
          query: q.query,
          maxPrice: q.maxPrice,
          minSpice: q.minSpice,
          maxSpice: q.maxSpice,
          maxPrepMinutes: q.maxPrepMinutes,
          vegType: q.vegType,
          jainOnly: q.jainOnly,
          excludeAllergens,
          onlyEligible: q.onlyEligible,
        },
      );
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
