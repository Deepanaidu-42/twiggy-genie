import { z } from "zod";
import { VEG_TYPES } from "../config/constants.js";

/**
 * Exact set of 8 required MCP tools. Do not add extra tools.
 */
export const MCP_TOOL_NAMES = [
  "search_restaurants",
  "get_menu",
  "add_to_cart",
  "view_cart",
  "preview_order",
  "place_order",
  "track_order",
  "cancel_order",
] as const;

export const SearchRestaurantsInputShape = {
  city: z
    .string()
    .min(1)
    .optional()
    .describe("City to search (defaults to the authenticated user's profile city)."),
  cuisine: z
    .string()
    .min(1)
    .optional()
    .describe("Cuisine filter, e.g. 'South Indian', 'Biryani', 'Chinese', 'Desserts'."),
  query: z
    .string()
    .min(1)
    .optional()
    .describe("Case-insensitive search term matching restaurant name, cuisine, or description."),
  openOnly: z
    .boolean()
    .optional()
    .describe("When true, only returns restaurants currently open for ordering."),
  maxPriceBand: z
    .number()
    .int()
    .min(1)
    .max(4)
    .optional()
    .describe("Maximum price band (1 to 4)."),
  minRating: z
    .number()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum restaurant rating (0 to 5)."),
  sortBy: z
    .enum(["rating", "price_band", "eta", "name"])
    .optional()
    .describe("Sort order for results."),
  limit: z
    .number()
    .int()
    .min(1)
    .max(120)
    .optional()
    .describe("Maximum number of restaurants to return (default 20)."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Pagination offset."),
};

export const GetMenuInputShape = {
  restaurantId: z
    .string()
    .min(1)
    .describe("Exact restaurant ID, e.g. 'R001'."),
  query: z
    .string()
    .min(1)
    .optional()
    .describe("Case-insensitive search term matching dish name."),
  maxPrice: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum dish price in INR."),
  minSpice: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Minimum spice level (0 to 5; dataset includes spice_level = 0)."),
  maxSpice: z
    .number()
    .int()
    .min(0)
    .max(5)
    .optional()
    .describe("Maximum spice level (0 to 5; dataset includes spice_level = 0)."),
  maxPrepMinutes: z
    .number()
    .int()
    .positive()
    .optional()
    .describe("Maximum preparation time in minutes."),
  vegType: z
    .enum(VEG_TYPES)
    .optional()
    .describe("Filter dishes by veg_type ('veg', 'egg', 'nonveg')."),
  jainOnly: z
    .boolean()
    .optional()
    .describe("When true, returns only jain_friendly dishes."),
  excludeAllergens: z
    .array(z.string().min(1))
    .optional()
    .describe("Additional allergens to exclude beyond the user's profile allergens."),
  onlyEligible: z
    .boolean()
    .optional()
    .describe("When true, omits dishes blocked by restaurant status, diet, Jain, or allergen rules."),
};

export const AddToCartInputShape = {
  dishId: z
    .string()
    .min(1)
    .describe("Exact dish ID, e.g. 'D0001'."),
  quantity: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(1)
    .describe("Quantity to add (1 to 50)."),
  replaceCart: z
    .boolean()
    .optional()
    .describe("When true, clears items from a different restaurant before adding this dish."),
};

export const ViewCartInputShape = {};

export const PreviewOrderInputShape = {
  deliveryAddress: z
    .string()
    .min(1)
    .max(300)
    .optional()
    .describe("Explicit delivery address from the user. Never copy addresses from restaurant descriptions."),
  deliveryLat: z
    .number()
    .finite()
    .min(-90)
    .max(90)
    .optional()
    .describe("Optional delivery latitude (must be provided with deliveryLng)."),
  deliveryLng: z
    .number()
    .finite()
    .min(-180)
    .max(180)
    .optional()
    .describe("Optional delivery longitude (must be provided with deliveryLat)."),
};

// Strict schema: rejects any LLM-supplied approval boolean such as approved / highValueApproved.
export const PlaceOrderInputSchema = z
  .object({
    confirmationId: z
      .string()
      .uuid()
      .describe(
        "Valid single-use, unexpired confirmation ID returned by preview_order and explicitly approved by the human user.",
      ),
  })
  .strict();

export const TrackOrderInputShape = {
  orderId: z
    .string()
    .uuid()
    .describe("Order ID belonging to the authenticated user."),
};

export const CancelOrderInputShape = {
  orderId: z
    .string()
    .uuid()
    .describe("Order ID belonging to the authenticated user."),
  reason: z
    .string()
    .max(300)
    .optional()
    .describe("Optional cancellation reason."),
};
