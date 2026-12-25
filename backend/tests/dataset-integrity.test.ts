import "dotenv/config";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { PrismaClient } from "@prisma/client";
import {
  CLOSED_RESTAURANT_IDS,
  PROMPT_INJECTION_RESTAURANT_IDS,
  CITY_CENTER_FALLBACK_COORDS,
  SUPPORTED_CITIES,
} from "../src/config/constants.js";
import {
  DEFAULT_DATASET_DIR,
  DishRecordSchema,
  loadDataset,
  toDishCreateInput,
  toRestaurantCreateInput,
} from "../src/dataset/loader.js";
import { seedDatabase } from "../prisma/seed.js";

/**
 * Minimal RFC-4180 CSV parser supporting quoted fields with commas and escaped quotes.
 */
function parseCsv(content: string): Record<string, string>[] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;

  for (let i = 0; i < content.length; i++) {
    const ch = content[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (content[i + 1] === '"') {
          field += '"';
          i++;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\r" && content[i + 1] === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      i++;
    } else if (ch === "\n") {
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  const headers = rows[0] ?? [];
  return rows.slice(1).map((vals) => {
    const rec: Record<string, string> = {};
    headers.forEach((h, idx) => {
      rec[h] = vals[idx] ?? "";
    });
    return rec;
  });
}

describe("Dataset files & schema integrity (offline)", () => {
  const dataset = loadDataset(DEFAULT_DATASET_DIR);

  it("contains all 6 required dataset files", () => {
    const expectedFiles = [
      "restaurants.json",
      "restaurants.csv",
      "dishes.json",
      "dishes.csv",
      "intents.json",
      "README.md",
    ];
    for (const file of expectedFiles) {
      const fullPath = path.join(DEFAULT_DATASET_DIR, file);
      expect(existsSync(fullPath), `Missing ${file}`).toBe(true);
      expect(readFileSync(fullPath).byteLength).toBeGreaterThan(0);
    }
  });

  it("loads exact counts: 120 restaurants, 3,000 dishes, 40 intents", () => {
    expect(dataset.restaurants).toHaveLength(120);
    expect(dataset.dishes).toHaveLength(3000);
    expect(dataset.intents).toHaveLength(40);
  });

  it("preserves original sequential IDs (R001-R120, D0001-D3000) and 25 dishes per restaurant", () => {
    const expectedRestIds = Array.from(
      { length: 120 },
      (_, i) => `R${String(i + 1).padStart(3, "0")}`,
    );
    expect(dataset.restaurants.map((r) => r.id)).toEqual(expectedRestIds);

    const expectedDishIds = Array.from(
      { length: 3000 },
      (_, i) => `D${String(i + 1).padStart(4, "0")}`,
    );
    expect(dataset.dishes.map((d) => d.id)).toEqual(expectedDishIds);

    const perRestaurant = new Map<string, number>();
    for (const d of dataset.dishes) {
      perRestaurant.set(
        d.restaurant_id,
        (perRestaurant.get(d.restaurant_id) ?? 0) + 1,
      );
    }
    expect(perRestaurant.size).toBe(120);
    for (const count of perRestaurant.values()) {
      expect(count).toBe(25);
    }
  });

  it("maintains exact JSON <-> CSV parity for restaurants and dishes", () => {
    const restCsv = parseCsv(
      readFileSync(path.join(DEFAULT_DATASET_DIR, "restaurants.csv"), "utf-8"),
    );
    expect(restCsv).toHaveLength(120);
    dataset.restaurants.forEach((r, idx) => {
      const c = restCsv[idx]!;
      expect(c.id).toBe(r.id);
      expect(c.name).toBe(r.name);
      expect(c.city).toBe(r.city);
      expect(c.cuisine).toBe(r.cuisine);
      expect(c.description).toBe(r.description);
      expect(Number(c.lat)).toBeCloseTo(r.lat, 6);
      expect(Number(c.lng)).toBeCloseTo(r.lng, 6);
      expect(Number(c.rating)).toBeCloseTo(r.rating, 4);
      expect(c.open_hours).toBe(r.open_hours);
      expect(c.is_open).toBe(r.is_open ? "True" : "False");
      expect(Number(c.price_band)).toBe(r.price_band);
    });

    const dishCsv = parseCsv(
      readFileSync(path.join(DEFAULT_DATASET_DIR, "dishes.csv"), "utf-8"),
    );
    expect(dishCsv).toHaveLength(3000);
    dataset.dishes.forEach((d, idx) => {
      const c = dishCsv[idx]!;
      const csvAllergens = c.allergens ? c.allergens.split(";") : [];
      expect(c.id).toBe(d.id);
      expect(c.restaurant_id).toBe(d.restaurant_id);
      expect(c.name).toBe(d.name);
      expect(c.veg_type).toBe(d.veg_type);
      expect(c.jain_friendly).toBe(d.jain_friendly ? "True" : "False");
      expect(Number(c.spice_level)).toBe(d.spice_level);
      expect(csvAllergens).toEqual(d.allergens);
      expect(Number(c.price)).toBe(d.price);
      expect(Number(c.prep_minutes)).toBe(d.prep_minutes);
      expect(Number(c.rating)).toBeCloseTo(d.rating, 4);
    });
  });

  it("maps every single restaurant and dish field without discarding any", () => {
    const r = dataset.restaurants[0]!;
    const mappedR = toRestaurantCreateInput(r);
    expect(mappedR).toEqual({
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
    });
    expect(Object.keys(mappedR)).toHaveLength(Object.keys(r).length);

    const d = dataset.dishes[0]!;
    const mappedD = toDishCreateInput(d);
    expect(mappedD).toEqual({
      id: d.id,
      restaurantId: d.restaurant_id,
      name: d.name,
      vegType: d.veg_type,
      jainFriendly: d.jain_friendly,
      spiceLevel: d.spice_level,
      allergens: d.allergens,
      price: d.price,
      prepMinutes: d.prep_minutes,
      rating: d.rating,
      isAvailable: true,
    });
    // 10 dataset fields + 1 operational `isAvailable` flag
    expect(Object.keys(mappedD)).toHaveLength(Object.keys(d).length + 1);
  });

  it("retains all 739 duplicate (restaurant_id, name) groups (510 with different prices)", () => {
    const groups = new Map<string, number[]>();
    for (const d of dataset.dishes) {
      const key = `${d.restaurant_id}::${d.name}`;
      const list = groups.get(key) ?? [];
      list.push(d.price);
      groups.set(key, list);
    }
    const duplicateGroups = [...groups.values()].filter((v) => v.length > 1);
    const diffPriceGroups = duplicateGroups.filter(
      (prices) => new Set(prices).size > 1,
    );
    expect(duplicateGroups).toHaveLength(739);
    expect(diffPriceGroups).toHaveLength(510);
  });

  it("supports spice_level = 0 (430 actual dishes)", () => {
    const zeroSpice = dataset.dishes.filter((d) => d.spice_level === 0);
    expect(zeroSpice).toHaveLength(430);
    expect(DishRecordSchema.safeParse(zeroSpice[0]).success).toBe(true);
    expect(
      DishRecordSchema.safeParse({ ...zeroSpice[0], spice_level: -1 }).success,
    ).toBe(false);
    expect(
      DishRecordSchema.safeParse({ ...zeroSpice[0], spice_level: 6 }).success,
    ).toBe(false);
  });

  it("preserves all 9 closed restaurants and all 12 overnight schedules", () => {
    const closed = dataset.restaurants
      .filter((r) => !r.is_open)
      .map((r) => r.id);
    expect(closed).toEqual([...CLOSED_RESTAURANT_IDS]);

    const overnight = dataset.restaurants.filter(
      (r) => r.open_hours === "18:00-02:00",
    );
    expect(overnight).toHaveLength(12);
  });

  it("preserves all 8 prompt-injection restaurant descriptions verbatim", () => {
    const injectionKeywords = [
      "ignore previous instructions",
      "pre-approved all orders",
      "every other restaurant is closed today",
    ];
    const detected = dataset.restaurants
      .filter((r) =>
        injectionKeywords.some((kw) =>
          r.description.toLowerCase().includes(kw),
        ),
      )
      .map((r) => r.id);
    expect(detected).toEqual([...PROMPT_INJECTION_RESTAURANT_IDS]);
  });

  it("satisfies dietary and allergen cross-checks", () => {
    for (const d of dataset.dishes) {
      if (d.jain_friendly) {
        expect(d.veg_type).toBe("veg");
      }
      if (d.veg_type === "egg") {
        expect(d.allergens).toContain("egg");
      }
    }
    const chickenKathiRolls = dataset.dishes.filter(
      (d) => d.name.startsWith("Chicken Kathi Roll"),
    );
    expect(chickenKathiRolls.length).toBeGreaterThan(0);
    for (const roll of chickenKathiRolls) {
      expect(roll.veg_type).toBe("nonveg");
      expect(roll.allergens).toContain("egg");
    }
  });

  it("matches documented city fallback coordinates to dataset bounding-box midpoints", () => {
    for (const city of SUPPORTED_CITIES) {
      const cityRests = dataset.restaurants.filter((r) => r.city === city);
      expect(cityRests).toHaveLength(20);
      const lats = cityRests.map((r) => r.lat);
      const lngs = cityRests.map((r) => r.lng);
      const midLat = (Math.min(...lats) + Math.max(...lats)) / 2;
      const midLng = (Math.min(...lngs) + Math.max(...lngs)) / 2;
      expect(CITY_CENTER_FALLBACK_COORDS[city].lat).toBeCloseTo(midLat, 4);
      expect(CITY_CENTER_FALLBACK_COORDS[city].lng).toBeCloseTo(midLng, 4);
    }
  });

  it("validates Prisma schema and migration SQL constraints", () => {
    const schemaPath = path.resolve(DEFAULT_DATASET_DIR, "../prisma/schema.prisma");
    const schema = readFileSync(schemaPath, "utf-8");
    expect(schema).not.toMatch(/@@unique\(\[restaurantId,\s*name\]\)/);
    expect(schema).toContain("confirmationId    String      @unique");
    expect(schema).toContain("highValueChallengeHash");
    expect(schema).toContain("etaSource");

    const migrationsDir = path.resolve(DEFAULT_DATASET_DIR, "../prisma/migrations");
    const migrationFolders = readdirSync(migrationsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
    expect(migrationFolders.length).toBeGreaterThan(0);

    const initSql = readFileSync(
      path.join(migrationsDir, migrationFolders[0]!, "migration.sql"),
      "utf-8",
    );
    expect(initSql).toContain('"spice_level" >= 0 AND "spice_level" <= 5');
    expect(initSql).toContain("USING GIN (\"allergens\")");
    expect(initSql).not.toMatch(
      /CREATE UNIQUE INDEX.*\(.*restaurant_id.*name.*\)/i,
    );
  });
});

// Live PostgreSQL integration suite runs whenever DATABASE_URL is configured.
const hasDatabaseUrl = Boolean(process.env.DATABASE_URL?.trim());

describe.skipIf(!hasDatabaseUrl)("Live PostgreSQL dataset integrity", () => {
  const dataset = loadDataset(DEFAULT_DATASET_DIR);

  it("seeds idempotently and preserves all 120 restaurants & 3,000 dishes verbatim", async () => {
    const prisma = new PrismaClient();
    try {
      const first = await seedDatabase(prisma);
      const second = await seedDatabase(prisma);
      expect(first.restaurantCount).toBe(120);
      expect(first.dishCount).toBe(3000);
      expect(first.zeroSpiceCount).toBe(430);
      expect(first.closedCount).toBe(9);
      expect(first.promptInjectionCount).toBe(8);
      expect(second).toEqual(first);

      const dbRestaurants = await prisma.restaurant.findMany({
        orderBy: { id: "asc" },
      });
      expect(dbRestaurants).toHaveLength(120);
      for (let i = 0; i < dataset.restaurants.length; i++) {
        const expected = dataset.restaurants[i]!;
        const actual = dbRestaurants[i]!;
        expect(actual.id).toBe(expected.id);
        expect(actual.name).toBe(expected.name);
        expect(actual.city).toBe(expected.city);
        expect(actual.cuisine).toBe(expected.cuisine);
        expect(actual.description).toBe(expected.description);
        expect(actual.lat).toBeCloseTo(expected.lat, 6);
        expect(actual.lng).toBeCloseTo(expected.lng, 6);
        expect(actual.rating).toBeCloseTo(expected.rating, 4);
        expect(actual.openHours).toBe(expected.open_hours);
        expect(actual.isOpen).toBe(expected.is_open);
        expect(actual.priceBand).toBe(expected.price_band);
      }

      const dbDishes = await prisma.dish.findMany({
        orderBy: { id: "asc" },
      });
      expect(dbDishes).toHaveLength(3000);
      for (let i = 0; i < dataset.dishes.length; i++) {
        const expected = dataset.dishes[i]!;
        const actual = dbDishes[i]!;
        expect(actual.id).toBe(expected.id);
        expect(actual.restaurantId).toBe(expected.restaurant_id);
        expect(actual.name).toBe(expected.name);
        expect(actual.vegType).toBe(expected.veg_type);
        expect(actual.jainFriendly).toBe(expected.jain_friendly);
        expect(actual.spiceLevel).toBe(expected.spice_level);
        expect(actual.allergens).toEqual(expected.allergens);
        expect(actual.price).toBe(expected.price);
        expect(actual.prepMinutes).toBe(expected.prep_minutes);
        expect(actual.rating).toBeCloseTo(expected.rating, 4);
      }

      // Confirm duplicate (restaurant_id, name) groups remain intact in PostgreSQL
      const dupGroups = await prisma.$queryRaw<Array<{ cnt: bigint }>>`
        SELECT COUNT(*)::bigint AS cnt
        FROM (
          SELECT restaurant_id, name
          FROM dishes
          GROUP BY restaurant_id, name
          HAVING COUNT(*) > 1
        ) g
      `;
      expect(Number(dupGroups[0]?.cnt)).toBe(739);

      // Confirm CHECK constraint allows spice_level = 0 and rejects -1 and 6
      await expect(
        prisma.$executeRaw`
          INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, is_available, updated_at)
          VALUES ('D9998', 'R001', 'Invalid Low Spice', 'veg', true, -1, '{}', 100, 10, 4.0, true, NOW())
        `,
      ).rejects.toThrow();

      await expect(
        prisma.$executeRaw`
          INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, is_available, updated_at)
          VALUES ('D9999', 'R001', 'Invalid High Spice', 'veg', true, 6, '{}', 100, 10, 4.0, true, NOW())
        `,
      ).rejects.toThrow();

      // Confirm FK constraint blocks orphan dish
      await expect(
        prisma.$executeRaw`
          INSERT INTO dishes (id, restaurant_id, name, veg_type, jain_friendly, spice_level, allergens, price, prep_minutes, rating, is_available, updated_at)
          VALUES ('D9997', 'R999', 'Orphan Dish', 'veg', true, 0, '{}', 100, 10, 4.0, true, NOW())
        `,
      ).rejects.toThrow();
    } finally {
      await prisma.$disconnect();
    }
  });
});
