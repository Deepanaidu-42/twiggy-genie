import { Router } from "express";
import { type PrismaClient } from "@prisma/client";
import { z } from "zod";
import { DIET_TYPES } from "../config/constants.js";
import { loginUser, registerUser } from "../services/auth.service.js";

const RegisterSchema = z
  .object({
    email: z.string().email(),
    password: z.string().min(8, "Password must be at least 8 characters"),
    name: z.string().min(1).max(120),
    diet: z.enum(DIET_TYPES).optional(),
    allergens: z.array(z.string().min(1)).optional(),
    city: z.string().min(1).max(80),
    budget: z.number().int().positive().nullable().optional(),
    deliveryAddress: z.string().max(300).nullable().optional(),
    deliveryLat: z.number().finite().min(-90).max(90).nullable().optional(),
    deliveryLng: z.number().finite().min(-180).max(180).nullable().optional(),
  })
  .refine(
    (data) =>
      (data.deliveryLat === undefined || data.deliveryLat === null) ===
      (data.deliveryLng === undefined || data.deliveryLng === null),
    {
      message: "Both deliveryLat and deliveryLng must be provided together.",
      path: ["deliveryLat"],
    },
  );

const LoginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export function createAuthRouter(prisma: PrismaClient): Router {
  const router = Router();

  router.post("/register", async (req, res, next) => {
    try {
      const body = RegisterSchema.parse(req.body);
      const result = await registerUser(prisma, body);
      res.status(201).json(result);
    } catch (err) {
      next(err);
    }
  });

  router.post("/login", async (req, res, next) => {
    try {
      const body = LoginSchema.parse(req.body);
      const result = await loginUser(prisma, body);
      res.status(200).json(result);
    } catch (err) {
      next(err);
    }
  });

  return router;
}
