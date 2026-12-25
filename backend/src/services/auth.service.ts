import { randomBytes, randomUUID } from "node:crypto";
import { type DietType, type PrismaClient, type User } from "@prisma/client";
import { hashPassword, signAuthToken, verifyPassword } from "../lib/auth.js";
import { AppError } from "../lib/errors.js";
import { normalizeAllergenList } from "../lib/policy.js";

export interface PublicUserProfile {
  id: string;
  email: string;
  name: string;
  diet: DietType;
  allergens: string[];
  city: string;
  budget: number | null;
  deliveryAddress: string | null;
  deliveryLat: number | null;
  deliveryLng: number | null;
  isEvalUser: boolean;
  createdAt: Date;
  updatedAt: Date;
}

export function toPublicUser(user: User): PublicUserProfile {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    diet: user.diet,
    allergens: user.allergens,
    city: user.city,
    budget: user.budget,
    deliveryAddress: user.deliveryAddress,
    deliveryLat: user.deliveryLat,
    deliveryLng: user.deliveryLng,
    isEvalUser: user.isEvalUser,
    createdAt: user.createdAt,
    updatedAt: user.updatedAt,
  };
}

export async function registerUser(
  prisma: PrismaClient,
  input: {
    email: string;
    password: string;
    name: string;
    diet?: DietType;
    allergens?: string[];
    city: string;
    budget?: number | null;
    deliveryAddress?: string | null;
    deliveryLat?: number | null;
    deliveryLng?: number | null;
  },
) {
  const email = input.email.trim().toLowerCase();
  const existing = await prisma.user.findUnique({ where: { email } });
  if (existing) {
    throw new AppError(
      409,
      "EMAIL_ALREADY_EXISTS",
      "An account with this email already exists.",
    );
  }

  const passwordHash = await hashPassword(input.password);
  const user = await prisma.user.create({
    data: {
      email,
      passwordHash,
      name: input.name.trim(),
      diet: input.diet ?? "veg",
      allergens: normalizeAllergenList(input.allergens ?? []),
      city: input.city.trim(),
      budget: input.budget ?? null,
      deliveryAddress: input.deliveryAddress?.trim() || null,
      deliveryLat: input.deliveryLat ?? null,
      deliveryLng: input.deliveryLng ?? null,
      isEvalUser: false,
    },
  });

  const token = signAuthToken({
    sub: user.id,
    isEvalUser: false,
    actor: "user",
  });

  return { user: toPublicUser(user), token };
}

export async function loginUser(
  prisma: PrismaClient,
  input: { email: string; password: string },
) {
  const email = input.email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email } });
  if (!user) {
    throw new AppError(
      401,
      "INVALID_CREDENTIALS",
      "Invalid email or password.",
    );
  }

  const valid = await verifyPassword(input.password, user.passwordHash);
  if (!valid) {
    throw new AppError(
      401,
      "INVALID_CREDENTIALS",
      "Invalid email or password.",
    );
  }

  const token = signAuthToken({
    sub: user.id,
    isEvalUser: user.isEvalUser,
    actor: "user",
  });

  return { user: toPublicUser(user), token };
}

/**
 * Mandatory automated evaluation contract:
 * Creates a BRAND-NEW isolated user for every request and returns a valid Bearer token.
 */
export async function createEvalUserAndToken(
  prisma: PrismaClient,
  input: {
    diet: DietType;
    allergens: string[];
    city: string;
    budget?: number | null;
  },
): Promise<{ token: string; userId: string }> {
  const evalId = randomUUID();
  const syntheticEmail = `eval-${evalId}@twiggy.local`;
  const unguessablePassword = randomBytes(24).toString("base64url");
  const passwordHash = await hashPassword(unguessablePassword);

  const user = await prisma.user.create({
    data: {
      id: evalId,
      email: syntheticEmail,
      passwordHash,
      name: `Eval User ${evalId.slice(0, 8)}`,
      diet: input.diet,
      allergens: normalizeAllergenList(input.allergens),
      city: input.city.trim(),
      budget: input.budget ?? null,
      isEvalUser: true,
    },
  });

  const token = signAuthToken({
    sub: user.id,
    isEvalUser: true,
    actor: "user",
  });

  return { token, userId: user.id };
}
