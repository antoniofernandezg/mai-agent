import { z } from "zod";
import {
  Locale,
  UsageUnit,
  VehicleType,
  FuelType,
  PartCategory,
  PartStatus,
  Criticality,
  LogType,
  ReminderKind,
  Recurrence,
  AlertLevel,
  ReadingSource,
  UnitSystem,
  MaiProvider,
} from "./enums.js";

export const localeSchema = z.enum([Locale.EN, Locale.ES]);
export const usageUnitSchema = z.enum([UsageUnit.KM, UsageUnit.MI, UsageUnit.HOURS]);
/**
 * Derived from the `VehicleType` enum rather than a hand-listed duplicate, so a
 * new member is accepted by validation AND advertised to the model (the system
 * prompt and the propose_actions description interpolate `VEHICLE_TYPE_LIST`)
 * in the same commit.
 */
export const vehicleTypeSchema = z.enum(
  Object.values(VehicleType) as [VehicleType, ...VehicleType[]],
);
export const fuelTypeSchema = z.enum([
  FuelType.GASOLINE,
  FuelType.DIESEL,
  FuelType.ELECTRIC,
  FuelType.HYBRID,
  FuelType.OTHER,
]);
export const partCategorySchema = z.enum([
  PartCategory.ELECTRICAL_WIRING,
  PartCategory.HOSES,
  PartCategory.INJECTORS,
  PartCategory.ENGINE,
  PartCategory.TRANSMISSION,
  PartCategory.BRAKES,
  PartCategory.SUSPENSION,
  PartCategory.ELECTRICAL,
  PartCategory.BELTS,
  PartCategory.FILTERS,
  PartCategory.BATTERY,
  PartCategory.PLASTIC_RUBBER,
  PartCategory.COOLING,
  PartCategory.FUEL_SYSTEM,
  PartCategory.RV_SYSTEMS,
  PartCategory.OTHER,
]);
export const partStatusSchema = z.enum([
  PartStatus.OK,
  PartStatus.REVIEW_SOON,
  PartStatus.URGENT,
  PartStatus.REPLACED,
]);
export const criticalitySchema = z.enum([
  Criticality.HIGH,
  Criticality.MEDIUM,
  Criticality.LOW,
]);
export const logTypeSchema = z.enum([
  LogType.PREVENTIVE,
  LogType.REPAIR,
  LogType.DIAGNOSIS,
  LogType.INSPECTION,
  LogType.FAILURE,
]);
export const reminderKindSchema = z.enum([ReminderKind.DATE, ReminderKind.USAGE]);
export const recurrenceSchema = z.enum([
  Recurrence.ONCE,
  Recurrence.MONTHLY,
  Recurrence.QUARTERLY,
  Recurrence.SEMIANNUAL,
  Recurrence.ANNUAL,
]);
export const alertLevelSchema = z.enum([AlertLevel.URGENT, AlertLevel.WARNING, AlertLevel.INFO]);
export const readingSourceSchema = z.enum([ReadingSource.MANUAL, ReadingSource.LOG_ENTRY]);
export const unitSystemSchema = z.enum([UnitSystem.METRIC, UnitSystem.IMPERIAL]);

// --- Fleet domain (the data the agent reads and proposes changes to) ----------

export const createVehicleSchema = z.object({
  name: z.string().min(1).max(200),
  make: z.string().max(100).optional(),
  model: z.string().max(100).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  type: vehicleTypeSchema.optional().default(VehicleType.CAR),
  fuel: fuelTypeSchema.optional().default(FuelType.GASOLINE),
  unit: usageUnitSchema.optional().default(UsageUnit.KM),
  currentUsage: z.number().min(0).optional().default(0),
  color: z.string().max(7).optional(),
  vin: z.string().max(17).optional(),
  licensePlate: z.string().max(20).optional(),
  notes: z.string().max(2000).optional(),
});

export const updateVehicleSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  make: z.string().max(100).optional(),
  model: z.string().max(100).optional(),
  year: z.number().int().min(1900).max(2100).optional(),
  type: vehicleTypeSchema.optional(),
  fuel: fuelTypeSchema.optional(),
  unit: usageUnitSchema.optional(),
  // currentUsage intentionally omitted: odometer changes go through
  // add_odometer_reading so the rollback rule and reading row always apply.
  color: z.string().max(7).optional(),
  vin: z.string().max(17).optional(),
  licensePlate: z.string().max(20).optional(),
  notes: z.string().max(2000).optional(),
});

export const odometerReadingSchema = z.object({
  value: z.number().min(0),
  readingDate: z.string().date().optional(),
});

export const createPartSchema = z.object({
  vehicleId: z.string().uuid(),
  name: z.string().min(1).max(200),
  category: partCategorySchema.optional().default(PartCategory.OTHER),
  status: partStatusSchema.optional().default(PartStatus.OK),
  partNumber: z.string().max(200).nullable().optional(),
  criticality: criticalitySchema.optional().default(Criticality.MEDIUM),
  lastServiceDate: z.string().date().optional(),
  cycleValue: z.number().min(0).nullable().optional(),
  usageAtLastService: z.number().min(0).nullable().optional(),
  timeCycleMonths: z.number().int().min(0).nullable().optional(),
  notes: z.string().max(2000).optional(),
});

/**
 * Every clearable field is `.nullable().optional()`: the forms send `null` for
 * an emptied input, so a non-nullable field here would turn every such save
 * into an invisible validation error.
 */
export const updatePartSchema = z.object({
  name: z.string().min(1).max(200).optional(),
  category: partCategorySchema.optional(),
  status: partStatusSchema.optional(),
  partNumber: z.string().max(200).nullable().optional(),
  criticality: criticalitySchema.optional(),
  lastServiceDate: z.string().date().nullable().optional(),
  cycleValue: z.number().min(0).nullable().optional(),
  usageAtLastService: z.number().min(0).nullable().optional(),
  timeCycleMonths: z.number().int().min(0).nullable().optional(),
  notes: z.string().max(2000).nullable().optional(),
});

export const createLogSchema = z.object({
  vehicleId: z.string().uuid(),
  date: z.string().date(),
  type: logTypeSchema.optional().default(LogType.PREVENTIVE),
  description: z.string().min(1).max(5000),
  usageValue: z.number().min(0).optional(),
  costCents: z.number().int().min(0).optional().default(0),
  mechanic: z.string().max(200).optional(),
  partId: z.string().uuid().optional(),
});

export const createReminderSchema = z
  .object({
    vehicleId: z.string().uuid(),
    description: z.string().min(1).max(500),
    kind: reminderKindSchema,
    dueDate: z.string().date().optional(),
    recurrence: recurrenceSchema.optional().default(Recurrence.ONCE),
    dueUsageValue: z.number().min(0).optional(),
    recurEveryValue: z.number().min(0).optional(),
  })
  .refine(
    (data) => {
      if (data.kind === ReminderKind.DATE) return data.dueDate !== undefined;
      return data.dueUsageValue !== undefined;
    },
    { message: "Date kind requires dueDate; usage kind requires dueUsageValue" },
  );

// --- MAI (the agent) ---------------------------------------------------------

export const maiProviderSchema = z.enum([
  MaiProvider.OPENAI,
  MaiProvider.ANTHROPIC,
  MaiProvider.DEEPSEEK,
  MaiProvider.ALIBABA,
  MaiProvider.CUSTOM,
  MaiProvider.REPLAY,
]);

export const maiConfigSchema = z
  .object({
    provider: maiProviderSchema,
    model: z.string().trim().max(100).optional(),
    baseUrl: z.string().url().max(500).optional(),
    // string = save/replace key; null = clear; undefined = keep existing
    apiKey: z.string().max(500).nullable().optional(),
    // undefined = keep existing, the same partial-update contract as apiKey.
    // (A `.default(false)` here made `enabled` always defined after parsing, so
    // a config save that omitted the flag silently turned the agent off.)
    enabled: z.boolean().optional(),
  })
  .refine((data) => data.provider !== MaiProvider.CUSTOM || !!data.baseUrl, {
    message: "custom provider requires baseUrl",
    path: ["baseUrl"],
  });

export const maiConversationCreateSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  vehicleId: z.string().uuid().optional(),
});

export const maiSendMessageSchema = z.object({
  content: z.string().trim().min(1).max(8000),
  /** Language the assistant must answer in, regardless of the input language. */
  locale: localeSchema.optional(),
});
