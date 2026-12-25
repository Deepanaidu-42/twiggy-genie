-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "public"."diet_type" AS ENUM ('veg', 'jain', 'eggetarian', 'nonveg');

-- CreateEnum
CREATE TYPE "public"."veg_type" AS ENUM ('veg', 'egg', 'nonveg');

-- CreateEnum
CREATE TYPE "public"."preview_status" AS ENUM ('PREVIEWED', 'AWAITING_HIGH_VALUE_APPROVAL', 'CONFIRMED', 'HIGH_VALUE_CONFIRMED', 'CONSUMED', 'EXPIRED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "public"."approval_channel" AS ENUM ('GENIE_UI', 'MCP_ELICITATION', 'API_OUT_OF_BAND');

-- CreateEnum
CREATE TYPE "public"."order_status" AS ENUM ('PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED', 'CANCELLED');

-- CreateEnum
CREATE TYPE "public"."eta_source" AS ENUM ('COORDINATES', 'CITY_CENTER_FALLBACK', 'CROSS_CITY_FALLBACK');

-- CreateEnum
CREATE TYPE "public"."message_role" AS ENUM ('user', 'assistant', 'tool');

-- CreateTable
CREATE TABLE "public"."users" (
    "id" UUID NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "diet" "public"."diet_type" NOT NULL DEFAULT 'veg',
    "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "city" TEXT NOT NULL,
    "budget" INTEGER,
    "delivery_address" TEXT,
    "delivery_lat" DOUBLE PRECISION,
    "delivery_lng" DOUBLE PRECISION,
    "is_eval_user" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "users_budget_positive_check" CHECK ("budget" IS NULL OR "budget" > 0)
);

-- CreateTable
CREATE TABLE "public"."restaurants" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "cuisine" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,
    "open_hours" TEXT NOT NULL,
    "is_open" BOOLEAN NOT NULL,
    "price_band" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "restaurants_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "restaurants_price_band_check" CHECK ("price_band" >= 1 AND "price_band" <= 4),
    CONSTRAINT "restaurants_rating_check" CHECK ("rating" >= 0 AND "rating" <= 5),
    CONSTRAINT "restaurants_lat_check" CHECK ("lat" >= -90 AND "lat" <= 90),
    CONSTRAINT "restaurants_lng_check" CHECK ("lng" >= -180 AND "lng" <= 180)
);

-- CreateTable
CREATE TABLE "public"."dishes" (
    "id" TEXT NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "veg_type" "public"."veg_type" NOT NULL,
    "jain_friendly" BOOLEAN NOT NULL,
    "spice_level" INTEGER NOT NULL,
    "allergens" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "price" INTEGER NOT NULL,
    "prep_minutes" INTEGER NOT NULL,
    "rating" DOUBLE PRECISION NOT NULL,
    "is_available" BOOLEAN NOT NULL DEFAULT true,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "dishes_pkey" PRIMARY KEY ("id"),
    -- Dataset README states 1-5, but 430 actual dishes have spice_level = 0.
    CONSTRAINT "dishes_spice_level_check" CHECK ("spice_level" >= 0 AND "spice_level" <= 5),
    CONSTRAINT "dishes_price_positive_check" CHECK ("price" > 0),
    CONSTRAINT "dishes_prep_minutes_positive_check" CHECK ("prep_minutes" > 0),
    CONSTRAINT "dishes_rating_check" CHECK ("rating" >= 0 AND "rating" <= 5)
);

-- CreateTable
CREATE TABLE "public"."carts" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "restaurant_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."cart_items" (
    "id" UUID NOT NULL,
    "cart_id" UUID NOT NULL,
    "dish_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unit_price_snapshot" INTEGER NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cart_items_quantity_check" CHECK ("quantity" >= 1 AND "quantity" <= 50),
    CONSTRAINT "cart_items_unit_price_check" CHECK ("unit_price_snapshot" > 0)
);

-- CreateTable
CREATE TABLE "public"."order_previews" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "status" "public"."preview_status" NOT NULL DEFAULT 'PREVIEWED',
    "items_snapshot" JSONB NOT NULL,
    "subtotal" INTEGER NOT NULL,
    "delivery_fee" INTEGER NOT NULL,
    "tax" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "user_budget_snapshot" INTEGER,
    "budget_exceeded" BOOLEAN NOT NULL DEFAULT false,
    "budget_delta" INTEGER,
    "requires_extra_approval" BOOLEAN NOT NULL DEFAULT false,
    "delivery_address" TEXT NOT NULL,
    "delivery_lat" DOUBLE PRECISION,
    "delivery_lng" DOUBLE PRECISION,
    "distance_km" DOUBLE PRECISION,
    "eta_source" "public"."eta_source" NOT NULL,
    "cross_city_delivery" BOOLEAN NOT NULL DEFAULT false,
    "prep_minutes" INTEGER NOT NULL,
    "batch_buffer_minutes" INTEGER NOT NULL DEFAULT 0,
    "travel_minutes" INTEGER NOT NULL,
    "eta_minutes" INTEGER NOT NULL,
    "approval_channel" "public"."approval_channel",
    "user_approved_at" TIMESTAMP(3),
    "high_value_challenge_hash" TEXT,
    "high_value_approved_at" TIMESTAMP(3),
    "expires_at" TIMESTAMP(3) NOT NULL,
    "consumed_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "order_previews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_previews_amounts_check" CHECK ("subtotal" >= 0 AND "delivery_fee" >= 0 AND "tax" >= 0 AND "total" >= 0),
    CONSTRAINT "order_previews_eta_check" CHECK ("prep_minutes" >= 0 AND "batch_buffer_minutes" >= 0 AND "travel_minutes" >= 0 AND "eta_minutes" >= 0)
);

-- CreateTable
CREATE TABLE "public"."orders" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "restaurant_id" TEXT NOT NULL,
    "confirmation_id" UUID NOT NULL,
    "status" "public"."order_status" NOT NULL DEFAULT 'PLACED',
    "subtotal" INTEGER NOT NULL,
    "delivery_fee" INTEGER NOT NULL,
    "tax" INTEGER NOT NULL,
    "total" INTEGER NOT NULL,
    "delivery_address" TEXT NOT NULL,
    "delivery_lat" DOUBLE PRECISION,
    "delivery_lng" DOUBLE PRECISION,
    "distance_km" DOUBLE PRECISION,
    "eta_source" "public"."eta_source" NOT NULL,
    "cross_city_delivery" BOOLEAN NOT NULL DEFAULT false,
    "prep_minutes" INTEGER NOT NULL,
    "travel_minutes" INTEGER NOT NULL,
    "eta_minutes" INTEGER NOT NULL,
    "high_value_approved" BOOLEAN NOT NULL DEFAULT false,
    "cancelled_reason" TEXT,
    "cancelled_at" TIMESTAMP(3),
    "placed_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "orders_amounts_check" CHECK ("subtotal" >= 0 AND "delivery_fee" >= 0 AND "tax" >= 0 AND "total" >= 0),
    CONSTRAINT "orders_eta_check" CHECK ("prep_minutes" >= 0 AND "travel_minutes" >= 0 AND "eta_minutes" >= 0)
);

-- CreateTable
CREATE TABLE "public"."order_items" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "dish_id" TEXT NOT NULL,
    "dish_name_snapshot" TEXT NOT NULL,
    "veg_type_snapshot" "public"."veg_type" NOT NULL,
    "allergens_snapshot" TEXT[],
    "quantity" INTEGER NOT NULL,
    "unit_price" INTEGER NOT NULL,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_items_quantity_check" CHECK ("quantity" >= 1 AND "quantity" <= 50),
    CONSTRAINT "order_items_unit_price_check" CHECK ("unit_price" > 0)
);

-- CreateTable
CREATE TABLE "public"."order_events" (
    "id" UUID NOT NULL,
    "order_id" UUID NOT NULL,
    "from_status" "public"."order_status",
    "to_status" "public"."order_status" NOT NULL,
    "note" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."conversations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "title" TEXT NOT NULL DEFAULT 'New Order Chat',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "public"."messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "role" "public"."message_role" NOT NULL,
    "content" TEXT NOT NULL,
    "tool_calls" JSONB,
    "tool_results" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "messages_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_email_key" ON "public"."users"("email");

-- CreateIndex
CREATE INDEX "users_city_idx" ON "public"."users"("city");

-- CreateIndex
CREATE INDEX "restaurants_city_cuisine_is_open_idx" ON "public"."restaurants"("city", "cuisine", "is_open");

-- CreateIndex
CREATE INDEX "restaurants_city_rating_idx" ON "public"."restaurants"("city", "rating" DESC);

-- CreateIndex
CREATE INDEX "dishes_restaurant_id_veg_type_jain_friendly_idx" ON "public"."dishes"("restaurant_id", "veg_type", "jain_friendly");

-- CreateIndex
CREATE INDEX "dishes_price_idx" ON "public"."dishes"("price");

-- CreateIndex
CREATE INDEX "dishes_spice_level_idx" ON "public"."dishes"("spice_level");

-- CreateIndex
CREATE INDEX "dishes_allergens_idx" ON "public"."dishes" USING GIN ("allergens");

-- CreateIndex
CREATE UNIQUE INDEX "carts_user_id_key" ON "public"."carts"("user_id");

-- CreateIndex
CREATE UNIQUE INDEX "cart_items_cart_id_dish_id_key" ON "public"."cart_items"("cart_id", "dish_id");

-- CreateIndex
CREATE INDEX "order_previews_user_id_status_expires_at_idx" ON "public"."order_previews"("user_id", "status", "expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "orders_confirmation_id_key" ON "public"."orders"("confirmation_id");

-- CreateIndex
CREATE INDEX "orders_user_id_placed_at_idx" ON "public"."orders"("user_id", "placed_at" DESC);

-- CreateIndex
CREATE INDEX "orders_status_idx" ON "public"."orders"("status");

-- CreateIndex
CREATE INDEX "order_items_order_id_idx" ON "public"."order_items"("order_id");

-- CreateIndex
CREATE INDEX "order_events_order_id_created_at_idx" ON "public"."order_events"("order_id", "created_at");

-- CreateIndex
CREATE INDEX "conversations_user_id_updated_at_idx" ON "public"."conversations"("user_id", "updated_at" DESC);

-- CreateIndex
CREATE INDEX "messages_conversation_id_created_at_idx" ON "public"."messages"("conversation_id", "created_at");

-- AddForeignKey
ALTER TABLE "public"."dishes" ADD CONSTRAINT "dishes_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."carts" ADD CONSTRAINT "carts_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."carts" ADD CONSTRAINT "carts_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."cart_items" ADD CONSTRAINT "cart_items_cart_id_fkey" FOREIGN KEY ("cart_id") REFERENCES "public"."carts"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."cart_items" ADD CONSTRAINT "cart_items_dish_id_fkey" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_previews" ADD CONSTRAINT "order_previews_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_previews" ADD CONSTRAINT "order_previews_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_restaurant_id_fkey" FOREIGN KEY ("restaurant_id") REFERENCES "public"."restaurants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."orders" ADD CONSTRAINT "orders_confirmation_id_fkey" FOREIGN KEY ("confirmation_id") REFERENCES "public"."order_previews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_items" ADD CONSTRAINT "order_items_dish_id_fkey" FOREIGN KEY ("dish_id") REFERENCES "public"."dishes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."order_events" ADD CONSTRAINT "order_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."conversations" ADD CONSTRAINT "conversations_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "public"."messages" ADD CONSTRAINT "messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "public"."conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
