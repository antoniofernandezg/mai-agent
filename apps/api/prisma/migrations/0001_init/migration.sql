-- Initial schema for the MAI reference implementation.
-- Reviewed by hand against prisma/schema.prisma (see docs/ARCHITECTURE.md).

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "UsageUnit" AS ENUM ('km', 'mi', 'hours');

-- CreateEnum
CREATE TYPE "VehicleType" AS ENUM ('car', 'pickup_truck', 'suv', 'offroad', 'camper_rv', 'travel_trailer', 'fifth_wheel', 'utility_trailer', 'classic', 'motorcycle', 'mower', 'other');

-- CreateEnum
CREATE TYPE "FuelType" AS ENUM ('gasoline', 'diesel', 'electric', 'hybrid', 'other');

-- CreateEnum
CREATE TYPE "PartCategory" AS ENUM ('electrical_wiring', 'hoses', 'injectors', 'engine', 'transmission', 'brakes', 'suspension', 'electrical', 'belts', 'filters', 'battery', 'plastic_rubber', 'cooling', 'fuel_system', 'rv_systems', 'other');

-- CreateEnum
CREATE TYPE "PartStatus" AS ENUM ('ok', 'review_soon', 'urgent', 'replaced');

-- CreateEnum
CREATE TYPE "Criticality" AS ENUM ('high', 'medium', 'low');

-- CreateEnum
CREATE TYPE "LogType" AS ENUM ('preventive', 'repair', 'diagnosis', 'inspection', 'failure');

-- CreateEnum
CREATE TYPE "ReminderKind" AS ENUM ('date', 'usage');

-- CreateEnum
CREATE TYPE "Recurrence" AS ENUM ('once', 'monthly', 'quarterly', 'semiannual', 'annual');

-- CreateEnum
CREATE TYPE "ReadingSource" AS ENUM ('manual', 'log_entry');

-- CreateEnum
CREATE TYPE "MaiProvider" AS ENUM ('openai', 'anthropic', 'deepseek', 'alibaba', 'custom', 'replay');

-- CreateEnum
CREATE TYPE "MaiMessageRole" AS ENUM ('user', 'assistant', 'tool');

-- CreateEnum
CREATE TYPE "MaiProposalStatus" AS ENUM ('pending', 'approved', 'rejected', 'expired');

-- CreateTable
CREATE TABLE "vehicles" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "make" TEXT,
    "model" TEXT,
    "year" INTEGER,
    "type" "VehicleType" NOT NULL DEFAULT 'car',
    "fuel" "FuelType" NOT NULL DEFAULT 'gasoline',
    "unit" "UsageUnit" NOT NULL DEFAULT 'km',
    "current_usage" DECIMAL(12,1) NOT NULL DEFAULT 0,
    "color" TEXT,
    "vin" TEXT,
    "license_plate" TEXT,
    "notes" TEXT,
    "created_by" UUID,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "vehicles_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "odometer_readings" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "value" DECIMAL(12,1) NOT NULL,
    "reading_date" DATE NOT NULL,
    "source" "ReadingSource" NOT NULL DEFAULT 'manual',
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "odometer_readings_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "parts" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "category" "PartCategory" NOT NULL DEFAULT 'other',
    "status" "PartStatus" NOT NULL DEFAULT 'ok',
    "part_number" TEXT,
    "criticality" "Criticality" NOT NULL DEFAULT 'medium',
    "core" BOOLEAN NOT NULL DEFAULT false,
    "last_service_date" DATE,
    "cycle_value" DECIMAL(12,1),
    "usage_at_last_service" DECIMAL(12,1),
    "time_cycle_months" INTEGER,
    "notes" TEXT,
    "created_by" UUID,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "parts_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "log_entries" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "part_id" UUID,
    "date" DATE NOT NULL,
    "type" "LogType" NOT NULL DEFAULT 'preventive',
    "description" TEXT NOT NULL,
    "usage_value" DECIMAL(12,1),
    "cost_cents" BIGINT NOT NULL DEFAULT 0,
    "currency" CHAR(3),
    "mechanic" TEXT,
    "created_by" UUID,
    "deleted_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "log_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "reminders" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID NOT NULL,
    "description" TEXT NOT NULL,
    "kind" "ReminderKind" NOT NULL DEFAULT 'date',
    "due_date" DATE,
    "recurrence" "Recurrence" NOT NULL DEFAULT 'once',
    "due_usage_value" DECIMAL(12,1),
    "recur_every_value" DECIMAL(12,1),
    "active" BOOLEAN NOT NULL DEFAULT true,
    "completed_at" TIMESTAMP(3),
    "parent_id" UUID,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "reminders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mai_configs" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "provider" "MaiProvider" NOT NULL DEFAULT 'openai',
    "model" TEXT,
    "base_url" TEXT,
    "api_key_encrypted" TEXT,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "updated_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mai_configs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mai_conversations" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "vehicle_id" UUID,
    "title" TEXT,
    "created_by" UUID,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "mai_conversations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mai_messages" (
    "id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "user_id" UUID,
    "role" "MaiMessageRole" NOT NULL,
    "content" TEXT NOT NULL,
    "tool_calls" JSONB,
    "tool_name" TEXT,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mai_messages_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mai_proposals" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "conversation_id" UUID NOT NULL,
    "actions" JSONB NOT NULL,
    "status" "MaiProposalStatus" NOT NULL DEFAULT 'pending',
    "results" JSONB,
    "decided_by" UUID,
    "decided_at" TIMESTAMP(3),
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mai_proposals_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mai_audit_events" (
    "id" UUID NOT NULL,
    "org_id" UUID NOT NULL,
    "user_id" UUID,
    "conversation_id" UUID,
    "proposal_id" UUID,
    "action" TEXT NOT NULL,
    "entity_type" TEXT,
    "entity_id" TEXT,
    "changes" JSONB,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "mai_audit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "idx_vehicles_org_active" ON "vehicles"("org_id");

-- CreateIndex
CREATE INDEX "idx_odometer_vehicle_date" ON "odometer_readings"("vehicle_id", "reading_date");

-- CreateIndex
CREATE INDEX "idx_parts_org_vehicle" ON "parts"("org_id", "vehicle_id");

-- CreateIndex
CREATE INDEX "idx_parts_org_status" ON "parts"("org_id", "status");

-- CreateIndex
CREATE INDEX "idx_logs_org_vehicle_date" ON "log_entries"("org_id", "vehicle_id", "date");

-- CreateIndex
CREATE INDEX "idx_reminders_org_active_due" ON "reminders"("org_id", "active", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "mai_configs_org_id_key" ON "mai_configs"("org_id");

-- CreateIndex
CREATE INDEX "idx_mai_conversations_org_created" ON "mai_conversations"("org_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_mai_messages_conversation_created" ON "mai_messages"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_mai_proposals_conversation_created" ON "mai_proposals"("conversation_id", "created_at");

-- CreateIndex
CREATE INDEX "idx_mai_audit_org_created" ON "mai_audit_events"("org_id", "created_at");

-- AddForeignKey
ALTER TABLE "odometer_readings" ADD CONSTRAINT "odometer_readings_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "parts" ADD CONSTRAINT "parts_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "log_entries" ADD CONSTRAINT "log_entries_part_id_fkey" FOREIGN KEY ("part_id") REFERENCES "parts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "reminders" ADD CONSTRAINT "reminders_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "reminders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mai_conversations" ADD CONSTRAINT "mai_conversations_vehicle_id_fkey" FOREIGN KEY ("vehicle_id") REFERENCES "vehicles"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mai_messages" ADD CONSTRAINT "mai_messages_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "mai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mai_proposals" ADD CONSTRAINT "mai_proposals_conversation_id_fkey" FOREIGN KEY ("conversation_id") REFERENCES "mai_conversations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

