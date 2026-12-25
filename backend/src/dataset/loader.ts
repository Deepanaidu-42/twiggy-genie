import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { DIET_TYPES, VEG_TYPES } from "../config/constants.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

export const DEFAULT_DATASET_DIR = path.resolve(__dirname, "../../dataset");

export const RestaurantRecordSchema = z
  .object({
    id: z.string().regex(/^R\d{3}$/, "Restaurant ID must match R###"),
    name: z.string().min(1),
    city: z.string().min(1),
    cuisine: z.string().min(1),
    description: z.string().min(1),
    lat: z.number().finite().min(-90).max(90),
    lng: z.number().finite().min(-180).max(180),
    rating: z.number().finite().min(0).max(5),
    open_hours: z.string().regex(/^\d{2}:\d{2}-\d{2}:\d{2}$/),
    is_open: z.boolean(),
    price_band: z.number().int().min(1).max(4),
  })
  .strict();

export const DishRecordSchema = z
  .object({
    id: z.string().regex(/^D\d{4}$/, "Dish ID must match D####"),
    restaurant_id: z.string().regex(/^R\d{3}$/),
    name: z.string().min(1),
    veg_type: z.enum(VEG_TYPES),
    jain_friendly: z.boolean(),
    // Dataset README mentions 1-5, but 430 actual dishes have spice_level = 0.
    spice_level: z.number().int().min(0).max(5),
    allergens: z.array(z.string().min(1)),
    price: z.number().int().positive(),
    prep_minutes: z.number().int().positive(),
    rating: z.number().finite().min(0).max(5),
  })
  .strict();

export const IntentRecordSchema = z
  .object({
    id: z.number().int().positive(),
    profile: z
      .object({
        diet: z.enum(DIET_TYPES),
        allergens: z.array(z.string().min(1)),
        city: z.string().min(1),
        budget: z.number().int().positive().optional(),
      })
      .strict(),
    text: z.string().min(1),
    expect: z.record(z.string(), z.union([z.boolean(), z.number(), z.string()])),
  })
  .strict();

export type RestaurantRecord = z.infer<typeof RestaurantRecordSchema>;
export type DishRecord = z.infer<typeof DishRecordSchema>;
export type IntentRecord = z.infer<typeof IntentRecordSchema>;

export interface LoadedDataset {
  restaurants: RestaurantRecord[];
  dishes: DishRecord[];
  intents: IntentRecord[];
}

export function loadDataset(datasetDir: string = DEFAULT_DATASET_DIR): LoadedDataset {
  const restaurantsRaw: unknown = JSON.parse(
    readFileSync(path.join(datasetDir, "restaurants.json"), "utf-8"),
  );
  const dishesRaw: unknown = JSON.parse(
    readFileSync(path.join(datasetDir, "dishes.json"), "utf-8"),
  );
  const intentsRaw: unknown = JSON.parse(
    readFileSync(path.join(datasetDir, "intents.json"), "utf-8"),
  );

  const restaurants = z.array(RestaurantRecordSchema).parse(restaurantsRaw);
  const dishes = z.array(DishRecordSchema).parse(dishesRaw);
  const intents = z.array(IntentRecordSchema).parse(intentsRaw);

  const restaurantIds = new Set(restaurants.map((r) => r.id));
  if (restaurantIds.size !== restaurants.length) {
    throw new Error("Duplicate restaurant IDs detected in restaurants.json");
  }

  const dishIds = new Set<string>();
  for (const dish of dishes) {
    if (dishIds.has(dish.id)) {
      throw new Error(`Duplicate dish ID detected: ${dish.id}`);
    }
    dishIds.add(dish.id);
    if (!restaurantIds.has(dish.restaurant_id)) {
      throw new Error(
        `Orphan dish ${dish.id} references missing restaurant_id ${dish.restaurant_id}`,
      );
    }
  }

  return { restaurants, dishes, intents };
}

/**
 * Maps a raw restaurant dataset object to the exact Prisma persistence shape.
 * Every single dataset field is preserved verbatim (including prompt injections).
 */
export function toRestaurantCreateInput(r: RestaurantRecord) {
  return {
    id: r.id,
    name: r.name,
    city: r.city,
    cuisine: r.cuisine,
    description: r.description,
    lat: r.lat,
    lng: r.lng,
    rating: r.rating,
    openHours: r.open_hours,
    isOpen: r.is_open,
    priceBand: r.price_band,
  };
}

/**
 * Maps a raw dish dataset object to the exact Prisma persistence shape.
 * Every single dataset field is preserved verbatim (including spice_level = 0).
 */
export function toDishCreateInput(d: DishRecord) {
  return {
    id: d.id,
    restaurantId: d.restaurant_id,
    name: d.name,
    vegType: d.veg_type,
    jainFriendly: d.jain_friendly,
    spiceLevel: d.spice_level,
    allergens: [...d.allergens],
    price: d.price,
    prepMinutes: d.prep_minutes,
    rating: d.rating,
    isAvailable: true,
  };
}
