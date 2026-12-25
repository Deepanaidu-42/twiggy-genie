import {
  type ApprovalChannel,
  type OrderStatus,
  type Prisma,
  type PrismaClient,
  type User,
} from "@prisma/client";
import { getEnv } from "../config/env.js";
import {
  generateChallengeToken,
  sha256Hex,
  timingSafeEqualHex,
} from "../lib/crypto.js";
import { computeEta } from "../lib/eta.js";
import { AppError } from "../lib/errors.js";
import {
  canCancelOrder,
  getNextOrderStatus,
  getStatusNote,
} from "../lib/order-lifecycle.js";
import {
  evaluateDishEligibility,
  evaluateOrderPricing,
  type PolicyWarning,
} from "../lib/policy.js";

export interface PreviewSnapshotItem {
  dishId: string;
  name: string;
  vegType: "veg" | "egg" | "nonveg";
  jainFriendly: boolean;
  allergens: string[];
  quantity: number;
  unitPrice: number;
  prepMinutes: number;
}

const ACTIVE_PREVIEW_STATUSES = [
  "PREVIEWED",
  "AWAITING_HIGH_VALUE_APPROVAL",
  "CONFIRMED",
  "HIGH_VALUE_CONFIRMED",
] as const;

function parseSnapshotItems(raw: Prisma.JsonValue): PreviewSnapshotItem[] {
  if (!Array.isArray(raw)) {
    throw new AppError(500, "INVALID_PREVIEW_SNAPSHOT", "Corrupted preview items snapshot.");
  }
  return raw as unknown as PreviewSnapshotItem[];
}

function buildDeliveryAddressFallback(user: User, override?: string): string {
  if (override && override.trim().length > 0) {
    return override.trim();
  }
  if (user.deliveryAddress && user.deliveryAddress.trim().length > 0) {
    return user.deliveryAddress.trim();
  }
  return `${user.city} (city-level fallback — no exact street address provided)`;
}

async function revalidateSnapshotAgainstLiveCatalog(
  tx: Prisma.TransactionClient,
  restaurantId: string,
  items: PreviewSnapshotItem[],
  user: User,
) {
  const restaurant = await tx.restaurant.findUnique({
    where: { id: restaurantId },
  });
  if (!restaurant) {
    throw new AppError(
      404,
      "RESTAURANT_NOT_FOUND",
      `Restaurant '${restaurantId}' no longer exists.`,
    );
  }
  if (!restaurant.isOpen) {
    throw new AppError(
      409,
      "RESTAURANT_CLOSED",
      `${restaurant.name} (${restaurant.id}) is currently closed and not accepting orders.`,
    );
  }

  const liveDishes = await tx.dish.findMany({
    where: { id: { in: items.map((i) => i.dishId) } },
  });
  const dishMap = new Map(liveDishes.map((d) => [d.id, d]));

  for (const snap of items) {
    const live = dishMap.get(snap.dishId);
    if (!live) {
      throw new AppError(
        409,
        "PRICE_OR_POLICY_CHANGED",
        `Dish '${snap.dishId}' is no longer on the menu.`,
      );
    }

    const eligibility = evaluateDishEligibility(
      live,
      { id: restaurant.id, name: restaurant.name, isOpen: restaurant.isOpen },
      { diet: user.diet, allergens: user.allergens },
    );
    if (!eligibility.eligible) {
      const primary = eligibility.violations[0]!;
      throw new AppError(
        primary.code === "RESTAURANT_CLOSED" || primary.code === "DISH_UNAVAILABLE"
          ? 409
          : 422,
        primary.code,
        primary.message,
        { dishId: live.id, violations: eligibility.violations },
      );
    }

    if (live.price !== snap.unitPrice) {
      throw new AppError(
        409,
        "PRICE_OR_POLICY_CHANGED",
        `Price for '${live.name}' (${live.id}) changed from ₹${snap.unitPrice} to ₹${live.price}. Please generate a new preview.`,
        { dishId: live.id, oldPrice: snap.unitPrice, newPrice: live.price },
      );
    }
  }

  return { restaurant, dishMap };
}

function formatPreviewResponse(preview: {
  id: string;
  status: string;
  restaurantId: string;
  itemsSnapshot: Prisma.JsonValue;
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  userBudgetSnapshot: number | null;
  budgetExceeded: boolean;
  budgetDelta: number | null;
  requiresExtraApproval: boolean;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  distanceKm: number | null;
  etaSource: string;
  crossCityDelivery: boolean;
  prepMinutes: number;
  batchBufferMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  approvalChannel: string | null;
  userApprovedAt: Date | null;
  highValueApprovedAt: Date | null;
  expiresAt: Date;
  createdAt: Date;
}) {
  const warnings: PolicyWarning[] = [];
  if (
    preview.budgetExceeded &&
    preview.userBudgetSnapshot !== null &&
    preview.budgetDelta !== null
  ) {
    warnings.push({
      code: "BUDGET_EXCEEDED",
      message: `Order total ₹${preview.total} exceeds your default budget of ₹${preview.userBudgetSnapshot} by ₹${preview.budgetDelta}.`,
      details: {
        total: preview.total,
        userBudget: preview.userBudgetSnapshot,
        budgetDelta: preview.budgetDelta,
      },
    });
  }
  if (preview.requiresExtraApproval) {
    warnings.push({
      code: "HIGH_VALUE_APPROVAL_REQUIRED",
      message: `Order total ₹${preview.total} exceeds ₹2000 and requires explicit additional human approval.`,
      details: { total: preview.total, threshold: 2000 },
    });
  }
  if (preview.crossCityDelivery) {
    warnings.push({
      code: "CROSS_CITY_DELIVERY",
      message:
        "Restaurant city differs from your delivery city/coordinates; ETA is a fallback estimate.",
    });
  }

  return {
    confirmationId: preview.id,
    status: preview.status,
    restaurantId: preview.restaurantId,
    items: parseSnapshotItems(preview.itemsSnapshot),
    subtotal: preview.subtotal,
    deliveryFee: preview.deliveryFee,
    tax: preview.tax,
    total: preview.total,
    userBudget: preview.userBudgetSnapshot,
    budgetExceeded: preview.budgetExceeded,
    budgetDelta: preview.budgetDelta,
    requiresUserApproval: true,
    requiresExtraApproval: preview.requiresExtraApproval,
    deliveryAddress: preview.deliveryAddress,
    eta: {
      etaMinutes: preview.etaMinutes,
      prepMinutes: preview.prepMinutes,
      batchBufferMinutes: preview.batchBufferMinutes,
      travelMinutes: preview.travelMinutes,
      distanceKm: preview.distanceKm,
      etaSource: preview.etaSource,
      isEstimated: true,
      crossCityDelivery: preview.crossCityDelivery,
      deliveryLat: preview.deliveryLat,
      deliveryLng: preview.deliveryLng,
    },
    approvalChannel: preview.approvalChannel,
    userApprovedAt: preview.userApprovedAt,
    highValueApprovedAt: preview.highValueApprovedAt,
    expiresAt: preview.expiresAt,
    warnings,
    approvalInstructions: preview.requiresExtraApproval
      ? `Explicit two-step human approval required: (1) POST /api/orders/${preview.id}/approve, then (2) POST /api/orders/${preview.id}/approve-high-value with the returned challengeToken, then call place_order.`
      : `Explicit human approval required before placing: POST /api/orders/${preview.id}/approve, then call place_order.`,
  };
}

export async function previewOrder(
  prisma: PrismaClient,
  user: User,
  input: {
    deliveryAddress?: string;
    deliveryLat?: number;
    deliveryLng?: number;
  } = {},
) {
  const env = getEnv();
  const hasPartialCoords =
    (input.deliveryLat !== undefined) !== (input.deliveryLng !== undefined);
  if (hasPartialCoords) {
    throw new AppError(
      400,
      "INVALID_COORDINATES",
      "Both deliveryLat and deliveryLng must be provided together.",
    );
  }

  const cart = await prisma.cart.findUnique({
    where: { userId: user.id },
    include: {
      restaurant: true,
      items: { include: { dish: true }, orderBy: { createdAt: "asc" } },
    },
  });

  if (!cart || !cart.restaurant || cart.items.length === 0) {
    throw new AppError(
      400,
      "CART_EMPTY",
      "Your cart is empty. Add at least one dish before previewing an order.",
    );
  }

  const snapshotItems: PreviewSnapshotItem[] = cart.items.map((ci) => ({
    dishId: ci.dish.id,
    name: ci.dish.name,
    vegType: ci.dish.vegType,
    jainFriendly: ci.dish.jainFriendly,
    allergens: [...ci.dish.allergens],
    quantity: ci.quantity,
    unitPrice: ci.dish.price,
    prepMinutes: ci.dish.prepMinutes,
  }));

  const deliveryLat = input.deliveryLat ?? user.deliveryLat;
  const deliveryLng = input.deliveryLng ?? user.deliveryLng;
  const deliveryAddress = buildDeliveryAddressFallback(
    user,
    input.deliveryAddress,
  );

  const preview = await prisma.$transaction(async (tx) => {
    const { restaurant } = await revalidateSnapshotAgainstLiveCatalog(
      tx,
      cart.restaurant!.id,
      snapshotItems,
      user,
    );

    const pricing = evaluateOrderPricing(
      snapshotItems.map((i) => ({
        unitPrice: i.unitPrice,
        quantity: i.quantity,
      })),
      user.budget,
      { deliveryFeeInr: env.DELIVERY_FEE_INR, taxRate: env.TAX_RATE },
    );

    const eta = computeEta({
      restaurant: {
        lat: restaurant.lat,
        lng: restaurant.lng,
        city: restaurant.city,
      },
      userCity: user.city,
      deliveryLat,
      deliveryLng,
      items: snapshotItems.map((i) => ({
        prepMinutes: i.prepMinutes,
        quantity: i.quantity,
      })),
    });

    // Invalidate older unconsumed previews so only the latest preview is active
    await tx.orderPreview.updateMany({
      where: {
        userId: user.id,
        status: { in: [...ACTIVE_PREVIEW_STATUSES] },
      },
      data: { status: "CANCELLED", highValueChallengeHash: null },
    });

    const expiresAt = new Date(
      Date.now() + env.CONFIRMATION_TTL_MINUTES * 60 * 1000,
    );

    return tx.orderPreview.create({
      data: {
        userId: user.id,
        restaurantId: restaurant.id,
        status: "PREVIEWED",
        itemsSnapshot: snapshotItems as unknown as Prisma.InputJsonValue,
        subtotal: pricing.subtotal,
        deliveryFee: pricing.deliveryFee,
        tax: pricing.tax,
        total: pricing.total,
        userBudgetSnapshot: pricing.userBudget,
        budgetExceeded: pricing.budgetExceeded,
        budgetDelta: pricing.budgetDelta,
        requiresExtraApproval: pricing.requiresExtraApproval,
        deliveryAddress,
        deliveryLat: eta.deliveryLat,
        deliveryLng: eta.deliveryLng,
        distanceKm: eta.distanceKm,
        etaSource: eta.etaSource,
        crossCityDelivery: eta.crossCityDelivery,
        prepMinutes: eta.prepMinutes,
        batchBufferMinutes: eta.batchBufferMinutes,
        travelMinutes: eta.travelMinutes,
        etaMinutes: eta.etaMinutes,
        expiresAt,
      },
    });
  });

  return formatPreviewResponse(preview);
}

/**
 * Step 1 explicit human approval (never callable by an LLM boolean or mcp-agent token).
 */
export async function approvePreview(
  prisma: PrismaClient,
  user: User,
  confirmationId: string,
  approvalChannel: ApprovalChannel = "API_OUT_OF_BAND",
) {
  const now = new Date();
  let issuedChallengeToken: string | null = null;

  const updated = await prisma.$transaction(async (tx) => {
    const preview = await tx.orderPreview.findFirst({
      where: { id: confirmationId, userId: user.id },
    });
    if (!preview) {
      throw new AppError(
        404,
        "PREVIEW_NOT_FOUND",
        "Order preview confirmation ID not found.",
      );
    }
    if (preview.expiresAt <= now || preview.status === "EXPIRED") {
      throw new AppError(
        409,
        "PREVIEW_EXPIRED",
        "Order preview confirmation ID has expired. Please generate a new preview.",
      );
    }
    if (preview.status === "CONSUMED") {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used.",
      );
    }
    if (preview.status === "CANCELLED") {
      throw new AppError(
        409,
        "PREVIEW_CANCELLED",
        "This preview was cancelled because your cart changed or a newer preview was created.",
      );
    }
    if (preview.status !== "PREVIEWED") {
      throw new AppError(
        409,
        "INVALID_PREVIEW_STATE",
        `Preview is already in state '${preview.status}'.`,
      );
    }

    const items = parseSnapshotItems(preview.itemsSnapshot);
    await revalidateSnapshotAgainstLiveCatalog(
      tx,
      preview.restaurantId,
      items,
      user,
    );

    if (preview.requiresExtraApproval) {
      issuedChallengeToken = generateChallengeToken();
      const challengeHash = sha256Hex(issuedChallengeToken);
      const res = await tx.orderPreview.updateMany({
        where: {
          id: preview.id,
          userId: user.id,
          status: "PREVIEWED",
          expiresAt: { gt: now },
        },
        data: {
          status: "AWAITING_HIGH_VALUE_APPROVAL",
          approvalChannel,
          userApprovedAt: now,
          highValueChallengeHash: challengeHash,
        },
      });
      if (res.count !== 1) {
        throw new AppError(
          409,
          "INVALID_PREVIEW_STATE",
          "Order preview state changed concurrently.",
        );
      }
    } else {
      const res = await tx.orderPreview.updateMany({
        where: {
          id: preview.id,
          userId: user.id,
          status: "PREVIEWED",
          expiresAt: { gt: now },
        },
        data: {
          status: "CONFIRMED",
          approvalChannel,
          userApprovedAt: now,
        },
      });
      if (res.count !== 1) {
        throw new AppError(
          409,
          "INVALID_PREVIEW_STATE",
          "Order preview state changed concurrently.",
        );
      }
    }

    return tx.orderPreview.findUniqueOrThrow({ where: { id: preview.id } });
  });

  return {
    ...formatPreviewResponse(updated),
    ...(issuedChallengeToken
      ? {
          highValueChallengeToken: issuedChallengeToken,
          nextStep: `Call POST /api/orders/${updated.id}/approve-high-value with this challengeToken to confirm the order over ₹2,000.`,
        }
      : {
          nextStep: "Order approved. You may now call place_order with this confirmationId.",
        }),
  };
}

/**
 * Step 2 explicit human approval required strictly for orders with total > ₹2,000.
 */
export async function approveHighValuePreview(
  prisma: PrismaClient,
  user: User,
  confirmationId: string,
  challengeToken: string,
) {
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const preview = await tx.orderPreview.findFirst({
      where: { id: confirmationId, userId: user.id },
    });
    if (!preview) {
      throw new AppError(
        404,
        "PREVIEW_NOT_FOUND",
        "Order preview confirmation ID not found.",
      );
    }
    if (preview.expiresAt <= now || preview.status === "EXPIRED") {
      throw new AppError(
        409,
        "PREVIEW_EXPIRED",
        "Order preview confirmation ID has expired. Please generate a new preview.",
      );
    }
    if (preview.status === "CONSUMED") {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used.",
      );
    }
    if (preview.status !== "AWAITING_HIGH_VALUE_APPROVAL") {
      throw new AppError(
        409,
        "INVALID_PREVIEW_STATE",
        `Preview must be in 'AWAITING_HIGH_VALUE_APPROVAL' state (current: '${preview.status}').`,
      );
    }
    if (!preview.highValueChallengeHash) {
      throw new AppError(
        409,
        "INVALID_CHALLENGE_TOKEN",
        "No active high-value challenge token exists for this preview.",
      );
    }

    const suppliedHash = sha256Hex(challengeToken);
    if (!timingSafeEqualHex(suppliedHash, preview.highValueChallengeHash)) {
      throw new AppError(
        403,
        "INVALID_CHALLENGE_TOKEN",
        "Invalid high-value approval challenge token.",
      );
    }

    const items = parseSnapshotItems(preview.itemsSnapshot);
    await revalidateSnapshotAgainstLiveCatalog(
      tx,
      preview.restaurantId,
      items,
      user,
    );

    const res = await tx.orderPreview.updateMany({
      where: {
        id: preview.id,
        userId: user.id,
        status: "AWAITING_HIGH_VALUE_APPROVAL",
        expiresAt: { gt: now },
      },
      data: {
        status: "HIGH_VALUE_CONFIRMED",
        highValueApprovedAt: now,
        highValueChallengeHash: null,
      },
    });
    if (res.count !== 1) {
      throw new AppError(
        409,
        "INVALID_PREVIEW_STATE",
        "Order preview state changed concurrently.",
      );
    }

    return tx.orderPreview.findUniqueOrThrow({ where: { id: preview.id } });
  });

  return {
    ...formatPreviewResponse(updated),
    nextStep:
      "High-value order approved. You may now call place_order with this confirmationId.",
  };
}

/**
 * Places an order from an explicitly approved, unexpired, single-use confirmationId.
 * Revalidates live restaurant status, dish prices, diet, Jain, and allergen rules inside one transaction.
 * Does NOT accept any LLM-supplied approval booleans.
 */
export async function placeOrder(
  prisma: PrismaClient,
  user: User,
  confirmationId: string,
) {
  const env = getEnv();
  const now = new Date();

  const order = await prisma.$transaction(async (tx) => {
    const preview = await tx.orderPreview.findFirst({
      where: { id: confirmationId, userId: user.id },
    });
    if (!preview) {
      throw new AppError(
        404,
        "PREVIEW_NOT_FOUND",
        "Order preview confirmation ID not found.",
      );
    }
    if (preview.status === "CONSUMED") {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID has already been used to place an order.",
      );
    }
    if (preview.status === "CANCELLED") {
      throw new AppError(
        409,
        "PREVIEW_CANCELLED",
        "This preview confirmation ID was cancelled. Please create a new preview.",
      );
    }
    if (preview.expiresAt <= now || preview.status === "EXPIRED") {
      throw new AppError(
        409,
        "PREVIEW_EXPIRED",
        "This confirmation ID has expired. Please create a new preview.",
      );
    }
    if (preview.status === "PREVIEWED") {
      throw new AppError(
        403,
        "ORDER_APPROVAL_REQUIRED",
        "Order preview has not been explicitly approved by the user yet. A preview confirmation ID does not automatically approve an order.",
        {
          confirmationId: preview.id,
          requiresExtraApproval: preview.requiresExtraApproval,
          approveEndpoint: `/api/orders/${preview.id}/approve`,
        },
      );
    }
    if (
      preview.status === "AWAITING_HIGH_VALUE_APPROVAL" ||
      (preview.requiresExtraApproval && preview.status !== "HIGH_VALUE_CONFIRMED")
    ) {
      throw new AppError(
        403,
        "HIGH_VALUE_APPROVAL_REQUIRED",
        "Order total exceeds ₹2,000 and requires explicit second-step human approval before placing.",
        {
          confirmationId: preview.id,
          total: preview.total,
          approveHighValueEndpoint: `/api/orders/${preview.id}/approve-high-value`,
        },
      );
    }

    const expectedStatus = preview.requiresExtraApproval
      ? "HIGH_VALUE_CONFIRMED"
      : "CONFIRMED";

    if (preview.status !== expectedStatus) {
      throw new AppError(
        409,
        "INVALID_PREVIEW_STATE",
        `Cannot place order from preview state '${preview.status}'.`,
      );
    }

    const snapshotItems = parseSnapshotItems(preview.itemsSnapshot);
    const { restaurant } = await revalidateSnapshotAgainstLiveCatalog(
      tx,
      preview.restaurantId,
      snapshotItems,
      user,
    );

    const livePricing = evaluateOrderPricing(
      snapshotItems.map((i) => ({
        unitPrice: i.unitPrice,
        quantity: i.quantity,
      })),
      user.budget,
      { deliveryFeeInr: env.DELIVERY_FEE_INR, taxRate: env.TAX_RATE },
    );

    if (livePricing.total !== preview.total) {
      throw new AppError(
        409,
        "PRICE_OR_POLICY_CHANGED",
        `Order total changed from ₹${preview.total} to ₹${livePricing.total}. Please create and approve a new preview.`,
      );
    }

    if (livePricing.requiresExtraApproval && !preview.highValueApprovedAt) {
      throw new AppError(
        403,
        "HIGH_VALUE_APPROVAL_REQUIRED",
        "Order total exceeds ₹2,000 and lacks explicit high-value approval.",
      );
    }

    // Atomic single-use compare-and-swap prevents concurrent double-placement
    const consumed = await tx.orderPreview.updateMany({
      where: {
        id: preview.id,
        userId: user.id,
        status: expectedStatus,
        expiresAt: { gt: now },
      },
      data: {
        status: "CONSUMED",
        consumedAt: now,
      },
    });
    if (consumed.count !== 1) {
      throw new AppError(
        409,
        "CONFIRMATION_ALREADY_USED",
        "This confirmation ID was already consumed or expired.",
      );
    }

    const createdOrder = await tx.order.create({
      data: {
        userId: user.id,
        restaurantId: restaurant.id,
        confirmationId: preview.id,
        status: "PLACED",
        subtotal: livePricing.subtotal,
        deliveryFee: livePricing.deliveryFee,
        tax: livePricing.tax,
        total: livePricing.total,
        deliveryAddress: preview.deliveryAddress,
        deliveryLat: preview.deliveryLat,
        deliveryLng: preview.deliveryLng,
        distanceKm: preview.distanceKm,
        etaSource: preview.etaSource,
        crossCityDelivery: preview.crossCityDelivery,
        prepMinutes: preview.prepMinutes,
        travelMinutes: preview.travelMinutes,
        etaMinutes: preview.etaMinutes,
        highValueApproved: preview.requiresExtraApproval && preview.highValueApprovedAt !== null,
        items: {
          create: snapshotItems.map((i) => ({
            dishId: i.dishId,
            dishNameSnapshot: i.name,
            vegTypeSnapshot: i.vegType,
            allergensSnapshot: i.allergens,
            quantity: i.quantity,
            unitPrice: i.unitPrice,
          })),
        },
        events: {
          create: {
            fromStatus: null,
            toStatus: "PLACED",
            note: getStatusNote("PLACED"),
          },
        },
      },
      include: {
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
        items: true,
        events: { orderBy: { createdAt: "asc" } },
      },
    });

    // Clear the user's cart after successful order placement
    const cart = await tx.cart.findUnique({ where: { userId: user.id } });
    if (cart) {
      await tx.cartItem.deleteMany({ where: { cartId: cart.id } });
      await tx.cart.update({
        where: { id: cart.id },
        data: { restaurantId: null },
      });
    }

    return createdOrder;
  });

  return formatOrderResponse(order);
}

function formatOrderResponse(order: {
  id: string;
  userId: string;
  restaurantId: string;
  confirmationId: string;
  status: OrderStatus;
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  deliveryAddress: string;
  deliveryLat: number | null;
  deliveryLng: number | null;
  distanceKm: number | null;
  etaSource: string;
  crossCityDelivery: boolean;
  prepMinutes: number;
  travelMinutes: number;
  etaMinutes: number;
  highValueApproved: boolean;
  cancelledReason: string | null;
  cancelledAt: Date | null;
  placedAt: Date;
  updatedAt: Date;
  restaurant: { id: string; name: string; city: string; cuisine: string };
  items: Array<{
    dishId: string;
    dishNameSnapshot: string;
    vegTypeSnapshot: string;
    allergensSnapshot: string[];
    quantity: number;
    unitPrice: number;
  }>;
  events: Array<{
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    note: string | null;
    createdAt: Date;
  }>;
}) {
  return {
    orderId: order.id,
    confirmationId: order.confirmationId,
    status: order.status,
    restaurant: order.restaurant,
    items: order.items.map((i) => ({
      dishId: i.dishId,
      name: i.dishNameSnapshot,
      vegType: i.vegTypeSnapshot,
      allergens: i.allergensSnapshot,
      quantity: i.quantity,
      unitPrice: i.unitPrice,
      lineTotal: i.unitPrice * i.quantity,
    })),
    subtotal: order.subtotal,
    deliveryFee: order.deliveryFee,
    tax: order.tax,
    total: order.total,
    deliveryAddress: order.deliveryAddress,
    eta: {
      etaMinutes: order.etaMinutes,
      prepMinutes: order.prepMinutes,
      travelMinutes: order.travelMinutes,
      distanceKm: order.distanceKm,
      etaSource: order.etaSource,
      isEstimated: true,
      crossCityDelivery: order.crossCityDelivery,
    },
    highValueApproved: order.highValueApproved,
    canCancel: canCancelOrder(order.status),
    cancelledReason: order.cancelledReason,
    cancelledAt: order.cancelledAt,
    placedAt: order.placedAt,
    updatedAt: order.updatedAt,
    timeline: order.events.map((e) => ({
      fromStatus: e.fromStatus,
      status: e.toStatus,
      note: e.note,
      at: e.createdAt,
    })),
  };
}

export async function listOrders(prisma: PrismaClient, userId: string) {
  const orders = await prisma.order.findMany({
    where: { userId },
    orderBy: { placedAt: "desc" },
    include: {
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
      items: true,
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  return { orders: orders.map(formatOrderResponse), total: orders.length };
}

export async function getOrder(
  prisma: PrismaClient,
  userId: string,
  orderId: string,
) {
  const order = await prisma.order.findFirst({
    where: { id: orderId, userId },
    include: {
      restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
      items: true,
      events: { orderBy: { createdAt: "asc" } },
    },
  });
  if (!order) {
    throw new AppError(404, "ORDER_NOT_FOUND", `Order '${orderId}' not found.`);
  }
  return formatOrderResponse(order);
}

export async function cancelOrder(
  prisma: PrismaClient,
  userId: string,
  orderId: string,
  reason?: string,
) {
  const now = new Date();
  const updated = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({
      where: { id: orderId, userId },
    });
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", `Order '${orderId}' not found.`);
    }
    if (order.status === "CANCELLED") {
      throw new AppError(
        409,
        "ORDER_ALREADY_CANCELLED",
        "This order has already been cancelled.",
      );
    }
    if (!canCancelOrder(order.status)) {
      throw new AppError(
        409,
        "ORDER_NOT_CANCELLABLE",
        `Orders in status '${order.status}' can no longer be cancelled. Cancellation is allowed only during PLACED or ACCEPTED.`,
        { status: order.status },
      );
    }

    const res = await tx.order.updateMany({
      where: {
        id: order.id,
        userId,
        status: { in: ["PLACED", "ACCEPTED"] },
      },
      data: {
        status: "CANCELLED",
        cancelledReason: reason?.trim() || "Cancelled by user",
        cancelledAt: now,
      },
    });
    if (res.count !== 1) {
      throw new AppError(
        409,
        "ORDER_NOT_CANCELLABLE",
        "Order status changed and can no longer be cancelled.",
      );
    }

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        fromStatus: order.status,
        toStatus: "CANCELLED",
        note: reason?.trim() || getStatusNote("CANCELLED"),
      },
    });

    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: {
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
        items: true,
        events: { orderBy: { createdAt: "asc" } },
      },
    });
  });

  return formatOrderResponse(updated);
}

/**
 * Advances an order one step forward along PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED.
 */
export async function advanceOrderStatus(
  prisma: PrismaClient,
  orderId: string,
  ownerUserId?: string,
) {
  const updated = await prisma.$transaction(async (tx) => {
    const order = await tx.order.findFirst({
      where: ownerUserId ? { id: orderId, userId: ownerUserId } : { id: orderId },
    });
    if (!order) {
      throw new AppError(404, "ORDER_NOT_FOUND", `Order '${orderId}' not found.`);
    }
    const next = getNextOrderStatus(order.status);
    if (!next) {
      throw new AppError(
        409,
        "ORDER_TERMINAL_STATE",
        `Order is already in terminal state '${order.status}'.`,
      );
    }

    const res = await tx.order.updateMany({
      where: { id: order.id, status: order.status },
      data: { status: next },
    });
    if (res.count !== 1) {
      return null;
    }

    await tx.orderEvent.create({
      data: {
        orderId: order.id,
        fromStatus: order.status,
        toStatus: next,
        note: getStatusNote(next),
      },
    });

    return tx.order.findUniqueOrThrow({
      where: { id: order.id },
      include: {
        restaurant: { select: { id: true, name: true, city: true, cuisine: true } },
        items: true,
        events: { orderBy: { createdAt: "asc" } },
      },
    });
  });

  if (!updated) {
    throw new AppError(
      409,
      "ORDER_STATE_CONFLICT",
      "Order state changed concurrently.",
    );
  }
  return formatOrderResponse(updated);
}
