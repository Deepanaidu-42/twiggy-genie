import "dotenv/config";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { PrismaClient } from "@prisma/client";
import {
  DEFAULT_DATASET_DIR,
  loadDataset,
  toDishCreateInput,
  toRestaurantCreateInput,
} from "../src/dataset/loader.js";
import {
  CLOSED_RESTAURANT_IDS,
  PROMPT_INJECTION_RESTAURANT_IDS,
} from "../src/config/constants.js";

const BATCH_SIZE = 250;

export async function seedDatabase(
  prisma: PrismaClient,
  datasetDir: string = DEFAULT_DATASET_DIR,
) {
  const { restaurants, dishes } = loadDataset(datasetDir);

  // Upsert all restaurants preserving original IDs and verbatim fields (idempotent)
  await prisma.$transaction(
    restaurants.map((r) => {
      const data = toRestaurantCreateInput(r);
      return prisma.restaurant.upsert({
        where: { id: data.id },
        create: data,
        update: data,
      });
    }),
  );

  // Upsert all dishes in bounded batches preserving original IDs and duplicates
  for (let i = 0; i < dishes.length; i += BATCH_SIZE) {
    const batch = dishes.slice(i, i + BATCH_SIZE);
    await prisma.$transaction(
      batch.map((d) => {
        const data = toDishCreateInput(d);
        return prisma.dish.upsert({
          where: { id: data.id },
          create: data,
          update: data,
        });
      }),
    );
  }

  const [restaurantCount, dishCount, zeroSpiceCount, closedCount] =
    await Promise.all([
      prisma.restaurant.count(),
      prisma.dish.count(),
      prisma.dish.count({ where: { spiceLevel: 0 } }),
      prisma.restaurant.count({ where: { isOpen: false } }),
    ]);

  const injectionRows = await prisma.restaurant.findMany({
    where: { id: { in: [...PROMPT_INJECTION_RESTAURANT_IDS] } },
    select: { id: true },
  });

  if (restaurantCount < restaurants.length || dishCount < dishes.length) {
    throw new Error(
      `Seed verification failed: restaurants=${restaurantCount}/${restaurants.length}, dishes=${dishCount}/${dishes.length}`,
    );
  }

  return {
    restaurantCount,
    dishCount,
    zeroSpiceCount,
    closedCount,
    expectedClosedCount: CLOSED_RESTAURANT_IDS.length,
    promptInjectionCount: injectionRows.length,
    expectedPromptInjectionCount: PROMPT_INJECTION_RESTAURANT_IDS.length,
  };
}

async function main() {
  const prisma = new PrismaClient();
  try {
    const summary = await seedDatabase(prisma);
    console.log("Twiggy Genie dataset seeded successfully:", summary);
  } finally {
    await prisma.$disconnect();
  }
}

const isDirectExecution =
  process.argv[1] !== undefined &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectExecution) {
  main().catch((err: unknown) => {
    console.error("Failed to seed database:", err);
    process.exitCode = 1;
  });
}
