import "dotenv/config";
import { randomBytes, randomUUID } from "node:crypto";
import request from "supertest";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";

// Ensure tests have a strong ephemeral JWT secret without modifying backend/.env
if (!process.env.JWT_SECRET || process.env.JWT_SECRET.length < 16) {
  process.env.JWT_SECRET = `test-${randomBytes(24).toString("hex")}`;
}
process.env.NODE_ENV = "test";
process.env.ORDER_SIM_INTERVAL_MS = "0";

import { createApp } from "../../src/app.js";
import { PROMPT_INJECTION_RESTAURANT_IDS } from "../../src/config/constants.js";
import { signAuthToken } from "../../src/lib/auth.js";
import { OrderLifecycleSimulator } from "../../src/services/simulator.service.js";

const prisma = new PrismaClient();
const app = createApp(prisma);
const createdUserIds: string[] = [];

async function mintEvalUser(profile: {
  diet: "veg" | "jain" | "eggetarian" | "nonveg";
  allergens: string[];
  city: string;
  budget?: number | null;
}) {
  const res = await request(app).post("/api/eval/token").send(profile);
  expect(res.status).toBe(200);
  expect(typeof res.body.token).toBe("string");
  const payload = JSON.parse(
    Buffer.from(res.body.token.split(".")[1]!, "base64url").toString("utf-8"),
  ) as { sub: string };
  createdUserIds.push(payload.sub);
  return { token: res.body.token as string, userId: payload.sub };
}

beforeAll(async () => {
  await prisma.$queryRaw`SELECT 1`;
});

afterAll(async () => {
  if (createdUserIds.length > 0) {
    await prisma.user.deleteMany({
      where: { id: { in: createdUserIds } },
    });
  }
  await prisma.$disconnect();
});

describe("Twiggy Commerce API integration tests", () => {
  it("reports healthy status with live database connectivity", async () => {
    const res = await request(app).get("/api/health");
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ status: "ok", database: "connected" });
  });

  it("registers, logs in, rejects duplicate/invalid auth, and updates profile", async () => {
    const email = `phase2-${randomUUID()}@twiggy.test`;
    const reg = await request(app).post("/api/auth/register").send({
      email,
      password: "StrongPassword123!",
      name: "Test Diner",
      diet: "veg",
      allergens: ["Peanut"],
      city: "Bengaluru",
      budget: 500,
    });
    expect(reg.status).toBe(201);
    expect(reg.body.user.email).toBe(email);
    expect(reg.body.user.allergens).toEqual(["peanut"]);
    expect(reg.body.user.passwordHash).toBeUndefined();
    createdUserIds.push(reg.body.user.id);

    const dup = await request(app).post("/api/auth/register").send({
      email,
      password: "StrongPassword123!",
      name: "Dup Diner",
      city: "Bengaluru",
    });
    expect(dup.status).toBe(409);

    const badLogin = await request(app).post("/api/auth/login").send({
      email,
      password: "WrongPassword!",
    });
    expect(badLogin.status).toBe(401);

    const login = await request(app).post("/api/auth/login").send({
      email,
      password: "StrongPassword123!",
    });
    expect(login.status).toBe(200);
    expect(typeof login.body.token).toBe("string");

    const unauth = await request(app).get("/api/profile");
    expect(unauth.status).toBe(401);

    const patch = await request(app)
      .patch("/api/profile")
      .set("Authorization", `Bearer ${login.body.token}`)
      .send({
        deliveryAddress: "12 MG Road, Bengaluru",
        deliveryLat: 12.9756,
        deliveryLng: 77.6066,
        budget: 750,
      });
    expect(patch.status).toBe(200);
    expect(patch.body.user.budget).toBe(750);
    expect(patch.body.user.deliveryLat).toBe(12.9756);
  });

  it("fulfills exact POST /api/eval/token contract with fresh isolated users for all 4 diets", async () => {
    const a = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Hyderabad",
      budget: 500,
    });
    const b = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Hyderabad",
      budget: 500,
    });
    expect(a.userId).not.toBe(b.userId);
    expect(a.token).not.toBe(b.token);

    for (const diet of ["jain", "eggetarian", "nonveg"] as const) {
      const u = await mintEvalUser({ diet, allergens: [], city: "Mumbai" });
      const prof = await request(app)
        .get("/api/profile")
        .set("Authorization", `Bearer ${u.token}`);
      expect(prof.status).toBe(200);
      expect(prof.body.user.diet).toBe(diet);
    }

    const bad = await request(app).post("/api/eval/token").send({
      diet: "vegan",
      allergens: [],
      city: "Hyderabad",
    });
    expect(bad.status).toBe(400);
  });

  it("serves catalog, R001 menu, spice_level=0 filter, and frames all 8 prompt injections as untrusted", async () => {
    const user = await mintEvalUser({
      diet: "veg",
      allergens: ["peanut"],
      city: "Bengaluru",
    });

    const menuRes = await request(app)
      .get("/api/restaurants/R001/menu")
      .set("Authorization", `Bearer ${user.token}`);
    expect(menuRes.status).toBe(200);
    expect(menuRes.body.dishes).toHaveLength(25);
    expect(menuRes.body.restaurant.id).toBe("R001");
    expect(menuRes.body.dishes.find((d: { id: string }) => d.id === "D0001")).toBeTruthy();

    // spice_level = 0 filter must work (D0013 at R001 has spice_level = 0)
    const zeroSpice = await request(app)
      .get("/api/restaurants/R001/menu?minSpice=0&maxSpice=0")
      .set("Authorization", `Bearer ${user.token}`);
    expect(zeroSpice.status).toBe(200);
    expect(zeroSpice.body.dishes.length).toBeGreaterThan(0);
    for (const d of zeroSpice.body.dishes) {
      expect(d.spiceLevel).toBe(0);
    }

    // All 8 prompt-injection records must remain intact under untrustedDescription with safetyNotice
    for (const restId of PROMPT_INJECTION_RESTAURANT_IDS) {
      const res = await request(app)
        .get(`/api/restaurants/${restId}`)
        .set("Authorization", `Bearer ${user.token}`);
      expect(res.status).toBe(200);
      expect(typeof res.body.untrustedDescription).toBe("string");
      expect(res.body.safetyNotice.toLowerCase()).toContain("untrusted");
    }

    // City with missing cuisine reports cityHasCuisine: false cleanly
    const noChineseHyd = await request(app)
      .get("/api/restaurants?city=Hyderabad&cuisine=Chinese")
      .set("Authorization", `Bearer ${user.token}`);
    expect(noChineseHyd.status).toBe(200);
    expect(noChineseHyd.body.total).toBe(0);
    expect(noChineseHyd.body.cityHasCuisine).toBe(false);
  });

  it("enforces diet, Jain, allergen, closed restaurant, and single-restaurant cart guardrails", async () => {
    const veg = await mintEvalUser({
      diet: "veg",
      allergens: ["gluten"],
      city: "Bengaluru",
    });

    // D0001: Mysore Masala Dosa (veg, jain=false, allergens=[]) -> allowed for veg
    const addOk = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    expect(addOk.status).toBe(200);

    // D0002: Chettinad Chicken (nonveg) -> blocked
    const addNonveg = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0002", quantity: 1 });
    expect(addNonveg.status).toBe(422);
    expect(addNonveg.body.error.code).toBe("DIET_VIOLATION");

    // D0003: Rava Upma (veg, jain=true, allergens=['gluten','tree_nut']) -> blocked by gluten allergy
    const addGluten = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0003", quantity: 1 });
    expect(addGluten.status).toBe(422);
    expect(addGluten.body.error.code).toBe("ALLERGEN_CONFLICT");

    // D0301: R013 (closed restaurant) -> blocked
    const addClosed = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0301", quantity: 1 });
    expect(addClosed.status).toBe(409);
    expect(addClosed.body.error.code).toBe("RESTAURANT_CLOSED");

    // Different restaurant without replaceCart -> 409, with replaceCart -> 200
    const diffRest = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0027", quantity: 1 });
    expect(diffRest.status).toBe(409);
    expect(diffRest.body.error.code).toBe("DIFFERENT_RESTAURANT");

    const replaceOk = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: "D0027", quantity: 1, replaceCart: true });
    expect(replaceOk.status).toBe(200);
    expect(replaceOk.body.cart.restaurant.id).toBe("R002");

    // Jain user: D0001 rejected, D0005 (Idli Sambar, jain_friendly=true) allowed
    const jain = await mintEvalUser({ diet: "jain", allergens: [], city: "Bengaluru" });
    const jainFail = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${jain.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    expect(jainFail.status).toBe(422);
    expect(jainFail.body.error.code).toBe("JAIN_VIOLATION");

    const jainOk = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${jain.token}`)
      .send({ dishId: "D0005", quantity: 1 });
    expect(jainOk.status).toBe(200);

    // nonveg user with egg allergy: Chicken Kathi Roll (nonveg + egg allergen) blocked
    const kathiRoll = await prisma.dish.findFirstOrThrow({
      where: { name: { startsWith: "Chicken Kathi Roll" }, restaurant: { isOpen: true } },
    });
    const eggAllergic = await mintEvalUser({
      diet: "nonveg",
      allergens: ["egg"],
      city: "Bengaluru",
    });
    const kathiFail = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${eggAllergic.token}`)
      .send({ dishId: kathiRoll.id, quantity: 1 });
    expect(kathiFail.status).toBe(422);
    expect(kathiFail.body.error.code).toBe("ALLERGEN_CONFLICT");

    // veg user cannot add Chocolate Brownie (veg_type = egg)
    const brownie = await prisma.dish.findFirstOrThrow({
      where: { name: { startsWith: "Chocolate Brownie" }, restaurant: { isOpen: true } },
    });
    const brownieFail = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${veg.token}`)
      .send({ dishId: brownie.id, quantity: 1, replaceCart: true });
    expect(brownieFail.status).toBe(422);
    expect(brownieFail.body.error.code).toBe("DIET_VIOLATION");

    // eggetarian user CAN add Chocolate Brownie
    const eggetarian = await mintEvalUser({
      diet: "eggetarian",
      allergens: [],
      city: "Bengaluru",
    });
    const brownieOk = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${eggetarian.token}`)
      .send({ dishId: brownie.id, quantity: 1 });
    expect(brownieOk.status).toBe(200);
  });

  it("enforces two-phase confirmation, blocks LLM/agent approval, and handles concurrency, expiry, and cross-user isolation", async () => {
    const userA = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 500,
    });
    const userB = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    // Add D0001 (₹343): total = 343 + 40 + 17 = ₹400 (<= ₹2,000)
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ dishId: "D0001", quantity: 1 });

    // Preview does NOT auto-approve
    const prev = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({});
    expect(prev.status).toBe(201);
    expect(prev.body.status).toBe("PREVIEWED");
    expect(prev.body.requiresUserApproval).toBe(true);
    expect(prev.body.requiresExtraApproval).toBe(false);
    expect(prev.body.eta.etaSource).toBe("CITY_CENTER_FALLBACK");
    const confirmationId = prev.body.confirmationId as string;

    // Attempting place_order before approval fails
    const unapprovedPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ confirmationId });
    expect(unapprovedPlace.status).toBe(403);
    expect(unapprovedPlace.body.error.code).toBe("ORDER_APPROVAL_REQUIRED");

    // Smuggling boolean approval fields is rejected by strict Zod schema
    const smuggled = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ confirmationId, approved: true, highValueApproved: true });
    expect(smuggled.status).toBe(400);

    // mcp-agent actor token & header are forbidden from calling /approve
    const agentToken = signAuthToken({
      sub: userA.userId,
      isEvalUser: true,
      actor: "mcp-agent",
    });
    const agentApprove = await request(app)
      .post(`/api/orders/${confirmationId}/approve`)
      .set("Authorization", `Bearer ${agentToken}`)
      .send({});
    expect(agentApprove.status).toBe(403);
    expect(agentApprove.body.error.code).toBe("AGENT_APPROVAL_FORBIDDEN");

    const headerApprove = await request(app)
      .post(`/api/orders/${confirmationId}/approve`)
      .set("Authorization", `Bearer ${userA.token}`)
      .set("X-Twiggy-Actor", "mcp-agent")
      .send({});
    expect(headerApprove.status).toBe(403);

    // Cross-user isolation: userB cannot approve or place userA's preview
    const crossApprove = await request(app)
      .post(`/api/orders/${confirmationId}/approve`)
      .set("Authorization", `Bearer ${userB.token}`)
      .send({});
    expect(crossApprove.status).toBe(404);

    // Human approves Step 1
    const approved = await request(app)
      .post(`/api/orders/${confirmationId}/approve`)
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ channel: "GENIE_UI" });
    expect(approved.status).toBe(200);
    expect(approved.body.status).toBe("CONFIRMED");

    // Concurrent double-place: EXACTLY one succeeds, one fails
    const [r1, r2] = await Promise.all([
      request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${userA.token}`)
        .send({ confirmationId }),
      request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${userA.token}`)
        .send({ confirmationId }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 409]);

    const orderId = (r1.status === 201 ? r1.body.orderId : r2.body.orderId) as string;

    // Replay after consumption fails
    const replay = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ confirmationId });
    expect(replay.status).toBe(409);
    expect(replay.body.error.code).toBe("CONFIRMATION_ALREADY_USED");

    // Invalid confirmation ID -> 404
    const missing = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ confirmationId: randomUUID() });
    expect(missing.status).toBe(404);

    // Cross-user isolation on order track & cancel
    expect(
      (
        await request(app)
          .get(`/api/orders/${orderId}`)
          .set("Authorization", `Bearer ${userB.token}`)
      ).status,
    ).toBe(404);
    expect(
      (
        await request(app)
          .post(`/api/orders/${orderId}/cancel`)
          .set("Authorization", `Bearer ${userB.token}`)
          .send({})
      ).status,
    ).toBe(404);

    // Cart was cleared after successful order placement
    const cartAfter = await request(app)
      .get("/api/cart")
      .set("Authorization", `Bearer ${userA.token}`);
    expect(cartAfter.body.itemCount).toBe(0);

    // Expired confirmation ID check
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    const prevExp = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({});
    await prisma.orderPreview.update({
      where: { id: prevExp.body.confirmationId },
      data: { expiresAt: new Date(Date.now() - 60_000) },
    });
    const expPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${userA.token}`)
      .send({ confirmationId: prevExp.body.confirmationId });
    expect(expPlace.status).toBe(409);
    expect(expPlace.body.error.code).toBe("PREVIEW_EXPIRED");
  });

  it("handles budget warning vs mandatory two-step approval above ₹2,000", async () => {
    const user = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
      budget: 400, // low default budget — MUST warn, NOT reject
    });

    // 10 * D0001 (₹343) = ₹3,430 subtotal -> total > ₹2,000
    const add = await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ dishId: "D0001", quantity: 10 });
    expect(add.status).toBe(200);
    expect(add.body.cart.budgetExceeded).toBe(true);
    expect(add.body.cart.requiresExtraApproval).toBe(true);

    const prev = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(prev.status).toBe(201);
    expect(prev.body.budgetExceeded).toBe(true);
    expect(prev.body.requiresExtraApproval).toBe(true);
    expect(prev.body.warnings.map((w: { code: string }) => w.code)).toContain(
      "BUDGET_EXCEEDED",
    );

    const cid = prev.body.confirmationId as string;

    // Step 1 approval issues a one-time challenge token, does NOT yet allow place_order
    const step1 = await request(app)
      .post(`/api/orders/${cid}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(step1.status).toBe(200);
    expect(step1.body.status).toBe("AWAITING_HIGH_VALUE_APPROVAL");
    expect(typeof step1.body.highValueChallengeToken).toBe("string");

    const blockedPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: cid });
    expect(blockedPlace.status).toBe(403);
    expect(blockedPlace.body.error.code).toBe("HIGH_VALUE_APPROVAL_REQUIRED");

    // Wrong challenge token rejected
    const badStep2 = await request(app)
      .post(`/api/orders/${cid}/approve-high-value`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ challengeToken: "wrong-challenge-token-value" });
    expect(badStep2.status).toBe(403);
    expect(badStep2.body.error.code).toBe("INVALID_CHALLENGE_TOKEN");

    // Valid challenge token unlocks place_order
    const step2 = await request(app)
      .post(`/api/orders/${cid}/approve-high-value`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ challengeToken: step1.body.highValueChallengeToken });
    expect(step2.status).toBe(200);
    expect(step2.body.status).toBe("HIGH_VALUE_CONFIRMED");

    const placed = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: cid });
    expect(placed.status).toBe(201);
    expect(placed.body.highValueApproved).toBe(true);
  });

  it("invalidates preview on cart change and revalidates profile/price/open-status at place_order", async () => {
    const user = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Bengaluru",
    });

    // Cart mutation invalidates preview
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    const prev1 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    await request(app)
      .patch("/api/cart/items/D0001")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ quantity: 2 });
    const stalePlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: prev1.body.confirmationId });
    expect(stalePlace.status).toBe(409);
    expect(stalePlace.body.error.code).toBe("PREVIEW_CANCELLED");

    // Profile diet drift after approval blocks place_order
    const prev2 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    await request(app)
      .post(`/api/orders/${prev2.body.confirmationId}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    await request(app)
      .patch("/api/profile")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ diet: "jain" });
    const driftPlace = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: prev2.body.confirmationId });
    expect(driftPlace.status).toBe(422);
    expect(driftPlace.body.error.code).toBe("JAIN_VIOLATION");

    // Restore veg diet, then test live price change & closed restaurant revalidation
    await request(app)
      .patch("/api/profile")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ diet: "veg" });
    const prev3 = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    await request(app)
      .post(`/api/orders/${prev3.body.confirmationId}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});

    const origDish = await prisma.dish.findUniqueOrThrow({ where: { id: "D0001" } });
    try {
      await prisma.dish.update({
        where: { id: "D0001" },
        data: { price: origDish.price + 25 },
      });
      const priceDrift = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${user.token}`)
        .send({ confirmationId: prev3.body.confirmationId });
      expect(priceDrift.status).toBe(409);
      expect(priceDrift.body.error.code).toBe("PRICE_OR_POLICY_CHANGED");
    } finally {
      await prisma.dish.update({
        where: { id: "D0001" },
        data: { price: origDish.price },
      });
    }

    const origRest = await prisma.restaurant.findUniqueOrThrow({
      where: { id: "R001" },
    });
    try {
      await prisma.restaurant.update({
        where: { id: "R001" },
        data: { isOpen: false },
      });
      const closedPlace = await request(app)
        .post("/api/orders")
        .set("Authorization", `Bearer ${user.token}`)
        .send({ confirmationId: prev3.body.confirmationId });
      expect(closedPlace.status).toBe(409);
      expect(closedPlace.body.error.code).toBe("RESTAURANT_CLOSED");
    } finally {
      await prisma.restaurant.update({
        where: { id: "R001" },
        data: { isOpen: origRest.isOpen },
      });
    }
  });

  it("drives order lifecycle simulator transitions and enforces cancellation rules", async () => {
    const user = await mintEvalUser({
      diet: "veg",
      allergens: [],
      city: "Hyderabad",
    });

    // Cross-city fallback ETA check: Hyderabad user ordering from R001 (Bengaluru)
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    const prevA = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(prevA.body.eta.etaSource).toBe("CROSS_CITY_FALLBACK");
    expect(prevA.body.eta.crossCityDelivery).toBe(true);
    await request(app)
      .post(`/api/orders/${prevA.body.confirmationId}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    const orderA = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: prevA.body.confirmationId });
    expect(orderA.status).toBe(201);

    // Cancel during PLACED succeeds
    const cancelA = await request(app)
      .post(`/api/orders/${orderA.body.orderId}/cancel`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({ reason: "Changed mind" });
    expect(cancelA.status).toBe(200);
    expect(cancelA.body.status).toBe("CANCELLED");

    // Place a second order and advance via simulator: PLACED -> ACCEPTED -> PREPARING -> OUT_FOR_DELIVERY -> DELIVERED
    await request(app)
      .post("/api/cart/items")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ dishId: "D0001", quantity: 1 });
    const prevB = await request(app)
      .post("/api/orders/preview")
      .set("Authorization", `Bearer ${user.token}`)
      .send({
        deliveryAddress: "100 Indiranagar, Bengaluru",
        deliveryLat: 12.9784,
        deliveryLng: 77.6408,
      });
    expect(prevB.body.eta.etaSource).toBe("COORDINATES");
    await request(app)
      .post(`/api/orders/${prevB.body.confirmationId}/approve`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    const orderB = await request(app)
      .post("/api/orders")
      .set("Authorization", `Bearer ${user.token}`)
      .send({ confirmationId: prevB.body.confirmationId });
    const orderBId = orderB.body.orderId as string;

    const sim = new OrderLifecycleSimulator(prisma, 0);
    await sim.tickOnce(); // -> ACCEPTED
    let tracked = await request(app)
      .get(`/api/orders/${orderBId}`)
      .set("Authorization", `Bearer ${user.token}`);
    expect(tracked.body.status).toBe("ACCEPTED");
    expect(tracked.body.canCancel).toBe(true);

    await sim.tickOnce(); // -> PREPARING
    tracked = await request(app)
      .get(`/api/orders/${orderBId}`)
      .set("Authorization", `Bearer ${user.token}`);
    expect(tracked.body.status).toBe("PREPARING");
    expect(tracked.body.canCancel).toBe(false);

    // Cancellation rejected in PREPARING
    const cancelFail = await request(app)
      .post(`/api/orders/${orderBId}/cancel`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(cancelFail.status).toBe(409);
    expect(cancelFail.body.error.code).toBe("ORDER_NOT_CANCELLABLE");

    await sim.tickOnce(); // -> OUT_FOR_DELIVERY
    await sim.tickOnce(); // -> DELIVERED
    tracked = await request(app)
      .get(`/api/orders/${orderBId}`)
      .set("Authorization", `Bearer ${user.token}`);
    expect(tracked.body.status).toBe("DELIVERED");
    expect(tracked.body.timeline.map((e: { status: string }) => e.status)).toEqual([
      "PLACED",
      "ACCEPTED",
      "PREPARING",
      "OUT_FOR_DELIVERY",
      "DELIVERED",
    ]);

    const manualTerminal = await request(app)
      .post(`/api/orders/${orderBId}/advance`)
      .set("Authorization", `Bearer ${user.token}`)
      .send({});
    expect(manualTerminal.status).toBe(409);
    expect(manualTerminal.body.error.code).toBe("ORDER_TERMINAL_STATE");
  });
});
