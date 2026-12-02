-- CreateEnum
CREATE TYPE "JourneyStatus" AS ENUM ('IN_PROGRESS', 'COMPLETED', 'FAILED');

-- CreateEnum
CREATE TYPE "CalculationMethod" AS ENUM ('GOOGLE_MAPS', 'ELAPSED_TIME_FALLBACK');

-- CreateEnum
CREATE TYPE "TransactionType" AS ENUM ('WALLET_TOPUP', 'JOURNEY_DEDUCTION', 'COMPANY_PAYOUT');

-- CreateEnum
CREATE TYPE "PaymentProvider" AS ENUM ('STRIPE', 'PAYHERE', 'SANDBOX');

-- CreateEnum
CREATE TYPE "TransactionStatus" AS ENUM ('PENDING', 'SUCCEEDED', 'FAILED');

-- CreateEnum
CREATE TYPE "PayoutMethod" AS ENUM ('STRIPE_CONNECT', 'BANK_TRANSFER');

-- CreateEnum
CREATE TYPE "PayoutStatus" AS ENUM ('PENDING', 'SETTLED');

-- CreateTable
CREATE TABLE "passengers" (
    "id" UUID NOT NULL,
    "passenger_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "nfc_uid" TEXT,
    "wallet_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "stripe_customer_id" TEXT,
    "google_id" TEXT,
    "apple_id" TEXT,
    "refresh_token_hash" TEXT,
    "fcm_token" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "passengers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "bus_companies" (
    "id" UUID NOT NULL,
    "company_id" TEXT NOT NULL,
    "company_name" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "stripe_connect_account_id" TEXT,
    "pending_ledger_balance" DECIMAL(12,2) NOT NULL DEFAULT 0,
    "is_onboarded" BOOLEAN NOT NULL DEFAULT false,
    "google_id" TEXT,
    "refresh_token_hash" TEXT,
    "bank_name" TEXT,
    "branch_name" TEXT,
    "account_number" TEXT,
    "account_holder_name" TEXT,
    "is_bank_verified" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "bus_companies_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "drivers" (
    "id" UUID NOT NULL,
    "driver_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "license_number" TEXT NOT NULL,
    "company_id" UUID,
    "is_on_shift" BOOLEAN NOT NULL DEFAULT false,
    "current_bus_registration" TEXT,
    "assigned_route_id" TEXT,
    "refresh_token_hash" TEXT,
    "fcm_token" TEXT,
    "google_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "drivers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "routes" (
    "id" UUID NOT NULL,
    "route_id" TEXT NOT NULL,
    "route_name" TEXT NOT NULL,
    "start_terminal" TEXT NOT NULL,
    "end_terminal" TEXT NOT NULL,
    "base_fare" DECIMAL(10,2) NOT NULL,
    "rate_per_km" DECIMAL(10,2) NOT NULL,
    "path_coordinates" JSONB NOT NULL DEFAULT '[]',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "routes_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "route_stops" (
    "id" UUID NOT NULL,
    "route_ref_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "distance_from_start" DOUBLE PRECISION NOT NULL,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "route_stops_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journeys" (
    "id" UUID NOT NULL,
    "passenger_id" UUID NOT NULL,
    "driver_id" UUID NOT NULL,
    "route_id" TEXT NOT NULL,
    "start_lat" DOUBLE PRECISION NOT NULL,
    "start_lng" DOUBLE PRECISION NOT NULL,
    "end_lat" DOUBLE PRECISION,
    "end_lng" DOUBLE PRECISION,
    "start_timestamp" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "end_timestamp" TIMESTAMP(3),
    "distance_km" DOUBLE PRECISION,
    "fare_calculated" DECIMAL(12,2),
    "status" "JourneyStatus" NOT NULL DEFAULT 'IN_PROGRESS',
    "payment_transaction_id" UUID,
    "calculation_method" "CalculationMethod" NOT NULL DEFAULT 'ELAPSED_TIME_FALLBACK',
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "journeys_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "transactions" (
    "id" UUID NOT NULL,
    "type" "TransactionType" NOT NULL,
    "payment_provider" "PaymentProvider",
    "status" "TransactionStatus" NOT NULL DEFAULT 'SUCCEEDED',
    "amount" DECIMAL(12,2) NOT NULL,
    "passenger_id" UUID,
    "company_id" UUID,
    "journey_id" UUID,
    "stripe_payment_intent_id" TEXT,
    "stripe_transfer_id" TEXT,
    "order_id" TEXT,
    "payhere_payment_id" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "transactions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "live_tracks" (
    "id" UUID NOT NULL,
    "driver_id" TEXT NOT NULL,
    "route_id" TEXT NOT NULL,
    "bus_number" TEXT,
    "latitude" DOUBLE PRECISION NOT NULL,
    "longitude" DOUBLE PRECISION NOT NULL,
    "speed" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "heading" DOUBLE PRECISION NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'ACTIVE',
    "eta_to_next_stop" DOUBLE PRECISION,
    "direction" TEXT NOT NULL DEFAULT 'FORWARD',
    "origin" TEXT,
    "destination" TEXT,
    "last_updated" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "live_tracks_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admins" (
    "id" UUID NOT NULL,
    "admin_id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "full_name" TEXT NOT NULL,
    "password_hash" TEXT NOT NULL,
    "refresh_token_hash" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "admins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payouts" (
    "id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "method" "PayoutMethod" NOT NULL,
    "status" "PayoutStatus" NOT NULL DEFAULT 'PENDING',
    "gross_amount" DECIMAL(12,2) NOT NULL,
    "platform_commission" DECIMAL(12,2) NOT NULL,
    "net_payout_amount" DECIMAL(12,2) NOT NULL,
    "bank_reference_id" TEXT,
    "stripe_transfer_id" TEXT,
    "settled_at" TIMESTAMP(3),
    "settled_by_admin_id" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "payouts_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "passengers_passenger_id_key" ON "passengers"("passenger_id");

-- CreateIndex
CREATE UNIQUE INDEX "passengers_email_key" ON "passengers"("email");

-- CreateIndex
CREATE UNIQUE INDEX "passengers_nfc_uid_key" ON "passengers"("nfc_uid");

-- CreateIndex
CREATE UNIQUE INDEX "bus_companies_company_id_key" ON "bus_companies"("company_id");

-- CreateIndex
CREATE UNIQUE INDEX "bus_companies_email_key" ON "bus_companies"("email");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_driver_id_key" ON "drivers"("driver_id");

-- CreateIndex
CREATE UNIQUE INDEX "drivers_email_key" ON "drivers"("email");

-- CreateIndex
CREATE INDEX "drivers_company_id_idx" ON "drivers"("company_id");

-- CreateIndex
CREATE INDEX "drivers_license_number_idx" ON "drivers"("license_number");

-- CreateIndex
CREATE UNIQUE INDEX "routes_route_id_key" ON "routes"("route_id");

-- CreateIndex
CREATE INDEX "route_stops_route_ref_id_sort_order_idx" ON "route_stops"("route_ref_id", "sort_order");

-- CreateIndex
CREATE INDEX "journeys_passenger_id_status_idx" ON "journeys"("passenger_id", "status");

-- CreateIndex
CREATE INDEX "journeys_driver_id_status_idx" ON "journeys"("driver_id", "status");

-- CreateIndex
CREATE INDEX "journeys_start_timestamp_idx" ON "journeys"("start_timestamp");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_stripe_payment_intent_id_key" ON "transactions"("stripe_payment_intent_id");

-- CreateIndex
CREATE UNIQUE INDEX "transactions_order_id_key" ON "transactions"("order_id");

-- CreateIndex
CREATE INDEX "transactions_passenger_id_created_at_idx" ON "transactions"("passenger_id", "created_at");

-- CreateIndex
CREATE INDEX "transactions_company_id_created_at_idx" ON "transactions"("company_id", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "live_tracks_driver_id_key" ON "live_tracks"("driver_id");

-- CreateIndex
CREATE INDEX "live_tracks_route_id_last_updated_idx" ON "live_tracks"("route_id", "last_updated");

-- CreateIndex
CREATE UNIQUE INDEX "admins_admin_id_key" ON "admins"("admin_id");

-- CreateIndex
CREATE UNIQUE INDEX "admins_email_key" ON "admins"("email");

-- CreateIndex
CREATE INDEX "payouts_company_id_status_idx" ON "payouts"("company_id", "status");

-- AddForeignKey
ALTER TABLE "drivers" ADD CONSTRAINT "drivers_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "bus_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "route_stops" ADD CONSTRAINT "route_stops_route_ref_id_fkey" FOREIGN KEY ("route_ref_id") REFERENCES "routes"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_passenger_id_fkey" FOREIGN KEY ("passenger_id") REFERENCES "passengers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journeys" ADD CONSTRAINT "journeys_driver_id_fkey" FOREIGN KEY ("driver_id") REFERENCES "drivers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_passenger_id_fkey" FOREIGN KEY ("passenger_id") REFERENCES "passengers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "bus_companies"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_journey_id_fkey" FOREIGN KEY ("journey_id") REFERENCES "journeys"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_company_id_fkey" FOREIGN KEY ("company_id") REFERENCES "bus_companies"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_settled_by_admin_id_fkey" FOREIGN KEY ("settled_by_admin_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- AddCheckConstraints (Fintech ledger invariants)
ALTER TABLE "passengers" ADD CONSTRAINT "passengers_wallet_balance_non_negative" CHECK ("wallet_balance" >= 0);
ALTER TABLE "bus_companies" ADD CONSTRAINT "bus_companies_pending_balance_non_negative" CHECK ("pending_ledger_balance" >= 0);
