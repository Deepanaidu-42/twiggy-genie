import {
  HIGH_VALUE_THRESHOLD_INR,
  type DietTypeValue,
  type VegTypeValue,
} from "../config/constants.js";

export interface PolicyViolation {
  code:
    | "RESTAURANT_CLOSED"
    | "DISH_UNAVAILABLE"
    | "DIET_VIOLATION"
    | "JAIN_VIOLATION"
    | "ALLERGEN_CONFLICT";
  message: string;
  allergens?: string[];
}

export interface PolicyWarning {
  code: "BUDGET_EXCEEDED" | "HIGH_VALUE_APPROVAL_REQUIRED" | "CROSS_CITY_DELIVERY";
  message: string;
  details?: Record<string, unknown>;
}

export interface PolicyUserProfile {
  diet: DietTypeValue;
  allergens: string[];
  budget: number | null;
}

export interface PolicyDish {
  id: string;
  name: string;
  vegType: VegTypeValue;
  jainFriendly: boolean;
  allergens: string[];
  price: number;
  isAvailable: boolean;
}

export interface PolicyRestaurant {
  id: string;
  name: string;
  isOpen: boolean;
}

export function normalizeAllergen(value: string): string {
  return value.trim().toLowerCase();
}

export function normalizeAllergenList(values: string[]): string[] {
  const unique = new Set<string>();
  for (const v of values) {
    const n = normalizeAllergen(v);
    if (n.length > 0) {
      unique.add(n);
    }
  }
  return [...unique];
}

export function findAllergenConflicts(
  dishAllergens: string[],
  userAllergens: string[],
): string[] {
  if (dishAllergens.length === 0 || userAllergens.length === 0) {
    return [];
  }
  const userSet = new Set(normalizeAllergenList(userAllergens));
  const conflicts: string[] = [];
  for (const raw of dishAllergens) {
    const norm = normalizeAllergen(raw);
    if (userSet.has(norm) && !conflicts.includes(norm)) {
      conflicts.push(norm);
    }
  }
  return conflicts;
}

export function isDishAllowedForDiet(
  dish: Pick<PolicyDish, "vegType" | "jainFriendly">,
  diet: DietTypeValue,
): { allowed: boolean; violation?: PolicyViolation } {
  if (diet === "nonveg") {
    return { allowed: true };
  }
  if (diet === "eggetarian") {
    if (dish.vegType === "veg" || dish.vegType === "egg") {
      return { allowed: true };
    }
    return {
      allowed: false,
      violation: {
        code: "DIET_VIOLATION",
        message: `Dish is '${dish.vegType}', which violates your 'eggetarian' diet.`,
      },
    };
  }
  if (diet === "veg") {
    if (dish.vegType === "veg") {
      return { allowed: true };
    }
    return {
      allowed: false,
      violation: {
        code: "DIET_VIOLATION",
        message: `Dish is '${dish.vegType}', which violates your 'veg' diet.`,
      },
    };
  }
  // jain: MUST be veg AND jain_friendly === true
  if (dish.vegType !== "veg" || !dish.jainFriendly) {
    return {
      allowed: false,
      violation: {
        code: "JAIN_VIOLATION",
        message:
          dish.vegType !== "veg"
            ? `Dish is '${dish.vegType}', which violates your 'jain' diet.`
            : "Dish is not marked jain_friendly in the restaurant menu.",
      },
    };
  }
  return { allowed: true };
}

export function evaluateDishEligibility(
  dish: PolicyDish,
  restaurant: PolicyRestaurant,
  profile: Pick<PolicyUserProfile, "diet" | "allergens">,
): { eligible: boolean; violations: PolicyViolation[] } {
  const violations: PolicyViolation[] = [];

  if (!restaurant.isOpen) {
    violations.push({
      code: "RESTAURANT_CLOSED",
      message: `${restaurant.name} (${restaurant.id}) is currently closed and not accepting orders.`,
    });
  }

  if (!dish.isAvailable) {
    violations.push({
      code: "DISH_UNAVAILABLE",
      message: `${dish.name} (${dish.id}) is currently unavailable.`,
    });
  }

  const dietResult = isDishAllowedForDiet(dish, profile.diet);
  if (!dietResult.allowed && dietResult.violation) {
    violations.push(dietResult.violation);
  }

  const conflicts = findAllergenConflicts(dish.allergens, profile.allergens);
  if (conflicts.length > 0) {
    violations.push({
      code: "ALLERGEN_CONFLICT",
      message: `${dish.name} (${dish.id}) contains restricted allergen(s): ${conflicts.join(", ")}.`,
      allergens: conflicts,
    });
  }

  return { eligible: violations.length === 0, violations };
}

export interface PricingInputItem {
  unitPrice: number;
  quantity: number;
}

export interface PricingSummary {
  subtotal: number;
  deliveryFee: number;
  tax: number;
  total: number;
  userBudget: number | null;
  budgetExceeded: boolean;
  budgetDelta: number | null;
  requiresExtraApproval: boolean;
  highValueThreshold: number;
  warnings: PolicyWarning[];
}

export function evaluateOrderPricing(
  items: PricingInputItem[],
  userBudget: number | null,
  options: { deliveryFeeInr: number; taxRate: number },
): PricingSummary {
  const subtotal = items.reduce(
    (sum, item) => sum + item.unitPrice * item.quantity,
    0,
  );
  const deliveryFee = subtotal === 0 ? 0 : options.deliveryFeeInr;
  const tax = Math.round(subtotal * options.taxRate);
  const total = subtotal + deliveryFee + tax;

  // User default budget is strictly an advisory WARNING (never a hard block).
  const budgetExceeded = userBudget !== null && total > userBudget;
  const budgetDelta = userBudget !== null ? total - userBudget : null;

  // Mandatory hard security gate strictly above ₹2,000 regardless of user.budget.
  const requiresExtraApproval = total > HIGH_VALUE_THRESHOLD_INR;

  const warnings: PolicyWarning[] = [];
  if (budgetExceeded && userBudget !== null && budgetDelta !== null) {
    warnings.push({
      code: "BUDGET_EXCEEDED",
      message: `Order total ₹${total} exceeds your default budget of ₹${userBudget} by ₹${budgetDelta}.`,
      details: { total, userBudget, budgetDelta },
    });
  }
  if (requiresExtraApproval) {
    warnings.push({
      code: "HIGH_VALUE_APPROVAL_REQUIRED",
      message: `Order total ₹${total} exceeds ₹${HIGH_VALUE_THRESHOLD_INR} and requires explicit additional human approval.`,
      details: { total, threshold: HIGH_VALUE_THRESHOLD_INR },
    });
  }

  return {
    subtotal,
    deliveryFee,
    tax,
    total,
    userBudget,
    budgetExceeded,
    budgetDelta,
    requiresExtraApproval,
    highValueThreshold: HIGH_VALUE_THRESHOLD_INR,
    warnings,
  };
}
