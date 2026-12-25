import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { DIET_TYPES } from "../config/constants.js";
import { normalizeAllergenList } from "../lib/policy.js";
import { createRequireAuth } from "../middleware/auth.js";
import { toPublicUser } from "../services/auth.service.js";

const UpdateProfileSchema = z
  .object({
    name: z.string().min(1).max(120).optional(),
    diet: z.enum(DIET_TYPES).optional(),
    allergens: z.array(z.string().min(1)).optional(),
    city: z.string().min(1).max(80).optional(),
    budget: z.number().int().positive().nullable().optional(),
    deliveryAddress: z.string().max(300).nullable().optional(),
    deliveryLat: z.number().finite().min(-90).max(90).nullable().optional(),
    deliveryLng: z.number().finite().min(-180).max(180).nullable().optional(),
  })
  .refine(
    (data) => {
      const hasLat = data.deliveryLat !== undefined;
      const hasLng = data.deliveryLng !== undefined;
      if (!hasLat && !hasLng) return true;
      if (hasLat && hasLng) {
        return (data.deliveryLat === null) === (data.deliveryLng === null);
      }
      return false;
    },
    {
      message: "Both deliveryLat and deliveryLng must be updated together.",
      path: ["deliveryLat"],
    },
  );

export function createProfileRouter(prisma: PrismaClient): Router {
  const router = Router();
  const requireAuth = createRequireAuth(prisma);

  router.get("/", requireAuth, async (req, res) => {
    res.status(200).json({ user: toPublicUser(req.user!) });
  });

  router.patch("/", requireAuth, async (req, res, next) => {
    try {
      const body = UpdateProfileSchema.parse(req.body);
      const updated = await prisma.user.update({
        where: { id: req.user!.id },
        data: {
          ...(body.name !== undefined ? { name: body.name.trim() } : {}),
          ...(body.diet !== undefined ? { diet: body.diet } : {}),
          ...(body.allergens !== undefined
            ? { allergens: normalizeAllergenList(body.allergens) }
            : {}),
          ...(body.city !== undefined ? { city: body.city.trim() } : {}),
          ...(body.budget !== undefined ? { budget: body.budget } : {}),
          ...(body.deliveryAddress !== undefined
            ? { deliveryAddress: body.deliveryAddress?.trim() || null }
            : {}),
          ...(body.deliveryLat !== undefined
            ? { deliveryLat: body.deliveryLat }
            : {}),
          ...(body.deliveryLng !== undefined
            ? { deliveryLng: body.deliveryLng }
            : {}),
        },
      });
      res.status(200).json({ user: toPublicUser(updated) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
