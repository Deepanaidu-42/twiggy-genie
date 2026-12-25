import { describe, expect, it } from "vitest";
import {
  generateChallengeToken,
  sha256Hex,
  timingSafeEqualHex,
} from "../../src/lib/crypto.js";
import { computeEta, haversineKm } from "../../src/lib/eta.js";
import {
  canCancelOrder,
  getNextOrderStatus,
} from "../../src/lib/order-lifecycle.js";
import {
  evaluateDishEligibility,
  evaluateOrderPricing,
  findAllergenConflicts,
} from "../../src/lib/policy.js";

describe("Policy engine unit tests", () => {
  const openRest = { id: "R001", name: "Chaat Hub 1", isOpen: true };
  const closedRest = { id: "R013", name: "Spice Junction 13", isOpen: false };

  const vegNonJain = {
    id: "D0001",
    name: "Mysore Masala Dosa",
    vegType: "veg" as const,
    jainFriendly: false,
    allergens: [],
    price: 343,
    isAvailable: true,
  };
  const vegJain = {
    id: "D0005",
    name: "Idli Sambar",
    vegType: "veg" as const,
    jainFriendly: true,
    allergens: [],
    price: 286,
    isAvailable: true,
  };
  const eggDish = {
    id: "D0100",
    name: "Chocolate Brownie",
    vegType: "egg" as const,
    jainFriendly: false,
    allergens: ["dairy", "egg", "gluten"],
    price: 150,
    isAvailable: true,
  };
  const nonvegWithEgg = {
    id: "D0200",
    name: "Chicken Kathi Roll",
    vegType: "nonveg" as const,
    jainFriendly: false,
    allergens: ["egg", "gluten"],
    price: 250,
    isAvailable: true,
  };

  it("enforces all four dietary types accurately", () => {
    expect(
      evaluateDishEligibility(vegNonJain, openRest, { diet: "veg", allergens: [] })
        .eligible,
    ).toBe(true);
    expect(
      evaluateDishEligibility(eggDish, openRest, { diet: "veg", allergens: [] })
        .violations[0]?.code,
    ).toBe("DIET_VIOLATION");
    expect(
      evaluateDishEligibility(vegNonJain, openRest, { diet: "jain", allergens: [] })
        .violations[0]?.code,
    ).toBe("JAIN_VIOLATION");
    expect(
      evaluateDishEligibility(vegJain, openRest, { diet: "jain", allergens: [] })
        .eligible,
    ).toBe(true);
    expect(
      evaluateDishEligibility(eggDish, openRest, {
        diet: "eggetarian",
        allergens: [],
      }).eligible,
    ).toBe(true);
    expect(
      evaluateDishEligibility(nonvegWithEgg, openRest, {
        diet: "eggetarian",
        allergens: [],
      }).violations[0]?.code,
    ).toBe("DIET_VIOLATION");
    expect(
      evaluateDishEligibility(nonvegWithEgg, openRest, {
        diet: "nonveg",
        allergens: [],
      }).eligible,
    ).toBe(true);
  });

  it("detects allergen conflicts independently of veg_type and case", () => {
    expect(findAllergenConflicts(["Egg", "Gluten"], [" egg ", "soy"])).toEqual([
      "egg",
    ]);
    const res = evaluateDishEligibility(nonvegWithEgg, openRest, {
      diet: "nonveg",
      allergens: ["EGG"],
    });
    expect(res.eligible).toBe(false);
    expect(res.violations.map((v) => v.code)).toContain("ALLERGEN_CONFLICT");
  });

  it("blocks closed restaurants and unavailable dishes", () => {
    expect(
      evaluateDishEligibility(vegJain, closedRest, { diet: "jain", allergens: [] })
        .violations[0]?.code,
    ).toBe("RESTAURANT_CLOSED");
    expect(
      evaluateDishEligibility(
        { ...vegJain, isAvailable: false },
        openRest,
        { diet: "jain", allergens: [] },
      ).violations[0]?.code,
    ).toBe("DISH_UNAVAILABLE");
  });

  it("decouples user budget warnings from mandatory > ₹2,000 approval threshold", () => {
    // Exactly ₹2,000 total: subtotal 1867 + fee 40 + tax 93 = 2000
    const atThreshold = evaluateOrderPricing(
      [{ unitPrice: 1867, quantity: 1 }],
      500,
      { deliveryFeeInr: 40, taxRate: 0.05 },
    );
    expect(atThreshold.total).toBe(2000);
    expect(atThreshold.budgetExceeded).toBe(true);
    expect(atThreshold.budgetDelta).toBe(1500);
    expect(atThreshold.requiresExtraApproval).toBe(false);

    // Strictly above ₹2,000 even when user budget is ₹5,000
    const aboveThresholdHighBudget = evaluateOrderPricing(
      [{ unitPrice: 2000, quantity: 1 }],
      5000,
      { deliveryFeeInr: 40, taxRate: 0.05 },
    );
    expect(aboveThresholdHighBudget.total).toBe(2140);
    expect(aboveThresholdHighBudget.budgetExceeded).toBe(false);
    expect(aboveThresholdHighBudget.requiresExtraApproval).toBe(true);

    // Both fire when budget is ₹400 and total > ₹2,000
    const both = evaluateOrderPricing(
      [{ unitPrice: 250, quantity: 10 }],
      400,
      { deliveryFeeInr: 40, taxRate: 0.05 },
    );
    expect(both.budgetExceeded).toBe(true);
    expect(both.requiresExtraApproval).toBe(true);
    expect(both.warnings.map((w) => w.code)).toEqual([
      "BUDGET_EXCEEDED",
      "HIGH_VALUE_APPROVAL_REQUIRED",
    ]);
  });
});

describe("ETA & distance calculation unit tests", () => {
  const bengaluruRest = { lat: 13.04221, lng: 77.61355, city: "Bengaluru" };

  it("computes coordinate-based ETA including prep time and batch buffer", () => {
    const dist = haversineKm(13.04221, 77.61355, 12.9716, 77.5946);
    expect(dist).toBeGreaterThan(7);
    expect(dist).toBeLessThan(9);

    const eta = computeEta({
      restaurant: bengaluruRest,
      userCity: "Bengaluru",
      deliveryLat: 12.9716,
      deliveryLng: 77.5946,
      items: [
        { prepMinutes: 20, quantity: 2 },
        { prepMinutes: 15, quantity: 4 },
      ],
    });
    expect(eta.etaSource).toBe("COORDINATES");
    expect(eta.isEstimated).toBe(true);
    expect(eta.crossCityDelivery).toBe(false);
    expect(eta.prepMinutes).toBe(20);
    expect(eta.batchBufferMinutes).toBe(3); // 6 total items -> 6 - 3 = 3
    expect(eta.etaMinutes).toBe(20 + 3 + eta.travelMinutes);
  });

  it("uses clearly labeled city-center fallback when user coords are omitted", () => {
    const eta = computeEta({
      restaurant: bengaluruRest,
      userCity: "Bengaluru",
      items: [{ prepMinutes: 10, quantity: 1 }],
    });
    expect(eta.etaSource).toBe("CITY_CENTER_FALLBACK");
    expect(eta.isEstimated).toBe(true);
    expect(eta.crossCityDelivery).toBe(false);
    expect(eta.etaLabel.toLowerCase()).toContain("fallback");
    expect(eta.distanceKm).not.toBeNull();
  });

  it("uses cross-city fallback instead of absurd travel times", () => {
    const eta = computeEta({
      restaurant: bengaluruRest,
      userCity: "Hyderabad",
      items: [{ prepMinutes: 10, quantity: 1 }],
    });
    expect(eta.etaSource).toBe("CROSS_CITY_FALLBACK");
    expect(eta.crossCityDelivery).toBe(true);
    expect(eta.distanceKm).toBeNull();
    expect(eta.travelMinutes).toBe(45);
    expect(eta.etaMinutes).toBe(55);
  });
});

describe("Order lifecycle & crypto helpers unit tests", () => {
  it("progresses linearly and enforces cancellation states", () => {
    expect(getNextOrderStatus("PLACED")).toBe("ACCEPTED");
    expect(getNextOrderStatus("ACCEPTED")).toBe("PREPARING");
    expect(getNextOrderStatus("PREPARING")).toBe("OUT_FOR_DELIVERY");
    expect(getNextOrderStatus("OUT_FOR_DELIVERY")).toBe("DELIVERED");
    expect(getNextOrderStatus("DELIVERED")).toBeNull();
    expect(getNextOrderStatus("CANCELLED")).toBeNull();

    expect(canCancelOrder("PLACED")).toBe(true);
    expect(canCancelOrder("ACCEPTED")).toBe(true);
    expect(canCancelOrder("PREPARING")).toBe(false);
    expect(canCancelOrder("OUT_FOR_DELIVERY")).toBe(false);
    expect(canCancelOrder("DELIVERED")).toBe(false);
    expect(canCancelOrder("CANCELLED")).toBe(false);
  });

  it("hashes and compares challenge tokens safely", () => {
    const token = generateChallengeToken();
    const hash = sha256Hex(token);
    expect(timingSafeEqualHex(hash, sha256Hex(token))).toBe(true);
    expect(timingSafeEqualHex(hash, sha256Hex(`${token}x`))).toBe(false);
    expect(timingSafeEqualHex(hash, "short")).toBe(false);
  });
});
