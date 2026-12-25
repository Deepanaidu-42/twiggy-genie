import { type Prisma, type PrismaClient, type User } from "@prisma/client";
import { getEnv } from "../config/env.js";
import { computeEta } from "../lib/eta.js";
import { AppError } from "../lib/errors.js";
import {
  evaluateDishEligibility,
  evaluateOrderPricing,
  type PolicyWarning,
} from "../lib/policy.js";

const ACTIVE_PREVIEW_STATUSES = [
  "PREVIEWED",
  "AWAITING_HIGH_VALUE_APPROVAL",
  "CONFIRMED",
  "HIGH_VALUE_CONFIRMED",
] as const;

async function invalidateUserActivePreviews(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  await tx.orderPreview.updateMany({
    where: {
      userId,
      status: { in: [...ACTIVE_PREVIEW_STATUSES] },
    },
    data: {
      status: "CANCELLED",
      highValueChallengeHash: null,
    },
  });
}

export async function getCart(prisma: PrismaClient, user: User) {
  const env = getEnv();
  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: {
        include: { dish: true },
        orderBy: { createdAt: "asc" },
      },
    },
  });

  if (!cart || !cart.restaurant || cart.items.length === 0) {
    const emptyPricing = evaluateOrderPricing([], user.budget, {
      deliveryFeeInr: env.DELIVERY_FEE_INR,
      taxRate: env.TAX_RATE,
    });
    return {
      restaurant: null,
      items: [],
      itemCount: 0,
      ...emptyPricing,
      eta: null,
      warnings: [] as PolicyWarning[],
    };
  }

  const items = cart.items.map((ci) => {
    const eligibility = evaluateDishEligibility(
      ci.dish,
      {
        id: cart.restaurant!.id,
        name: cart.restaurant!.name,
        isOpen: cart.restaurant!.isOpen,
      },
      { diet: user.diet, allergens: user.allergens },
    );
    return {
      dishId: ci.dishId,
      name: ci.dish.name,
      vegType: ci.dish.vegType,
      jainFriendly: ci.dish.jainFriendly,
      spiceLevel: ci.dish.spiceLevel,
      allergens: ci.dish.allergens,
      quantity: ci.quantity,
      unitPrice: ci.dish.price,
      lineTotal: ci.dish.price * ci.quantity,
      prepMinutes: ci.dish.prepMinutes,
      eligible: eligibility.eligible,
      ineligibleReasons: eligibility.violations,
    };
  });

  const pricing = evaluateOrderPricing(
    items.map((i) => ({ unitPrice: i.unitPrice, quantity: i.quantity })),
    user.budget,
    { deliveryFeeInr: env.DELIVERY_FEE_INR, taxRate: env.TAX_RATE },
  );

  const eta = computeEta({
    restaurant: {
      lat: cart.restaurant.lat,
      lng: cart.restaurant.lng,
      city: cart.restaurant.city,
    },
    userCity: user.city,
    deliveryLat: user.deliveryLat,
    deliveryLng: user.deliveryLng,
    items: items.map((i) => ({
      prepMinutes: i.prepMinutes,
      quantity: i.quantity,
    })),
  });

  const warnings: PolicyWarning[] = [...pricing.warnings];
  if (eta.crossCityDelivery) {
    warnings.push({
      code: "CROSS_CITY_DELIVERY",
      message: eta.etaLabel,
      details: {
        restaurantCity: cart.restaurant.city,
        userCity: user.city,
      },
    });
  }

  return {
    restaurant: {
      id: cart.restaurant.id,
      name: cart.restaurant.name,
      city: cart.restaurant.city,
      cuisine: cart.restaurant.cuisine,
      isOpen: cart.restaurant.isOpen,
      openHours: cart.restaurant.openHours,
    },
    items,
    itemCount: items.reduce((sum, i) => sum + i.quantity, 0),
    ...pricing,
    eta,
    warnings,
  };
}

export async function addToCart(
  prisma: PrismaClient,
  user: User,
  input: { dishId: string; quantity: number; replaceCart?: boolean },
) {
  if (!Number.isInteger(input.quantity) || input.quantity < 1 || input.quantity > 50) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      "Quantity must be an integer between 1 and 50.",
    );
  }

  const dish = await prisma.dish.findUnique({
    where: { id: input.dishId },
    include: { restaurant: true },
  });
  if (!dish) {
    throw new AppError(404, "DISH_NOT_FOUND", `Dish '${input.dishId}' not found.`);
  }

  const eligibility = evaluateDishEligibility(
    dish,
    {
      id: dish.restaurant.id,
      name: dish.restaurant.name,
      isOpen: dish.restaurant.isOpen,
    },
    { diet: user.diet, allergens: user.allergens },
  );

  if (!eligibility.eligible) {
    const primary = eligibility.violations[0]!;
    const statusCode =
      primary.code === "RESTAURANT_CLOSED" || primary.code === "DISH_UNAVAILABLE"
        ? 409
        : 422;
    throw new AppError(statusCode, primary.code, primary.message, {
      dishId: dish.id,
      restaurantId: dish.restaurant.id,
      violations: eligibility.violations,
    });
  }

  await prisma.$transaction(async (tx) => {
    let cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: { items: true },
    });

    if (!cart) {
      cart = await tx.cart.create({
        data: { userId: user.id, restaurantId: dish.restaurantId },
        include: { items: true },
      });
    } else if (
      cart.restaurantId &&
      cart.restaurantId !== dish.restaurantId &&
      cart.items.length > 0
    ) {
      if (!input.replaceCart) {
        throw new AppError(
          409,
          "DIFFERENT_RESTAURANT",
          `Your cart already contains items from ${cart.restaurantId}. Pass replaceCart: true to switch to ${dish.restaurantId}.`,
          {
            currentRestaurantId: cart.restaurantId,
            requestedRestaurantId: dish.restaurantId,
          },
        );
      }
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      cart = await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
        include: { items: true },
      });
    } else if (cart.restaurantId !== dish.restaurantId) {
      cart = await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: dish.restaurantId },
        include: { items: true },
      });
    }

    const existingItem = await tx.cartItem.findUnique({
      where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
    });

    const newQuantity = (existingItem?.quantity ?? 0) + input.quantity;
    if (newQuantity > 50) {
      throw new AppError(
        400,
        "INVALID_QUANTITY",
        `Maximum quantity per dish is 50 (attempted ${newQuantity}).`,
      );
    }

    await tx.cartItem.upsert({
      where: { cartId_dishId: { cartId: cart.id, dishId: dish.id } },
      create: {
        cartId: cart.id,
        dishId: dish.id,
        quantity: newQuantity,
        unitPriceSnapshot: dish.price,
      },
      update: {
        quantity: newQuantity,
        unitPriceSnapshot: dish.price,
      },
    });

    // Any cart modification invalidates prior unconsumed confirmation previews.
    await invalidateUserActivePreviews(tx, user.id);
  });

  const updatedCart = await getCart(prisma, user);
  return {
    addedItem: {
      dishId: dish.id,
      name: dish.name,
      quantityAdded: input.quantity,
      unitPrice: dish.price,
      restaurantId: dish.restaurantId,
    },
    cart: updatedCart,
    warnings: updatedCart.warnings,
  };
}

export async function updateCartItemQuantity(
  prisma: PrismaClient,
  user: User,
  dishId: string,
  quantity: number,
) {
  if (!Number.isInteger(quantity) || quantity < 0 || quantity > 50) {
    throw new AppError(
      400,
      "INVALID_QUANTITY",
      "Quantity must be an integer between 0 and 50.",
    );
  }

  await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({
      where: { userId: user.id },
      include: { items: true },
    });
    if (!cart) {
      throw new AppError(404, "CART_ITEM_NOT_FOUND", "Item not found in cart.");
    }
    const existing = cart.items.find((i) => i.dishId === dishId);
    if (!existing) {
      throw new AppError(404, "CART_ITEM_NOT_FOUND", "Item not found in cart.");
    }

    if (quantity === 0) {
      await tx.cartItem.delete({ where: { id: existing.id } });
      const remaining = await tx.cartItem.count({ where: { cartId: cart.id } });
      if (remaining === 0) {
        await tx.cart.update({
          where: { id: cart.id },
          data: { restaurantId: null },
        });
      }
    } else {
      await tx.cartItem.update({
        where: { id: existing.id },
        data: { quantity },
      });
    }

    await invalidateUserActivePreviews(tx, user.id);
  });

  return getCart(prisma, user);
}

export async function removeCartItem(
  prisma: PrismaClient,
  user: User,
  dishId: string,
) {
  return updateCartItemQuantity(prisma, user, dishId, 0);
}

export async function clearCart(prisma: PrismaClient, user: User) {
  await prisma.$transaction(async (tx) => {
    const cart = await tx.cart.findUnique({ where: { userId: user.id } });
    if (cart) {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
    }
    await invalidateUserActivePreviews(tx, user.id);
  });

  return getCart(prisma, user);
}
