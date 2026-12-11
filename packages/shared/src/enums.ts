export const Locale = {
  EN: "en",
  ES: "es",
} as const;
export type Locale = (typeof Locale)[keyof typeof Locale];

export const UsageUnit = {
  KM: "km",
  MI: "mi",
  HOURS: "hours",
} as const;
export type UsageUnit = (typeof UsageUnit)[keyof typeof UsageUnit];

export const VehicleType = {
  CAR: "car",
  PICKUP_TRUCK: "pickup_truck",
  SUV: "suv",
  OFFROAD: "offroad",
  CAMPER_RV: "camper_rv",
  TRAVEL_TRAILER: "travel_trailer",
  FIFTH_WHEEL: "fifth_wheel",
  UTILITY_TRAILER: "utility_trailer",
  CLASSIC: "classic",
  MOTORCYCLE: "motorcycle",
  MOWER: "mower",
  OTHER: "other",
} as const;
export type VehicleType = (typeof VehicleType)[keyof typeof VehicleType];

/**
 * Towable (non-motorized) types: travel trailers, fifth wheels and utility
 * trailers have no engine or drivetrain, so engine wear items never fit them.
 * `camper_rv` is reserved for drivable motorhomes.
 */
export const TOWABLE_TYPES: readonly VehicleType[] = [
  VehicleType.TRAVEL_TRAILER,
  VehicleType.FIFTH_WHEEL,
  VehicleType.UTILITY_TRAILER,
];

/** True for the towable types; null/undefined/unknown strings are false. */
export function isTowableType(type: string | null | undefined): boolean {
  return !!type && (TOWABLE_TYPES as readonly string[]).includes(type);
}

/**
 * Comma-separated `VehicleType` values for model-facing prose: the system
 * prompt and the `propose_actions` tool description both interpolate this one
 * value. Deriving it from the enum is what keeps the list the model is told to
 * use in sync with `vehicleTypeSchema`, the schema that validates its answer.
 */
export const VEHICLE_TYPE_LIST = Object.values(VehicleType).join(", ");

export const FuelType = {
  GASOLINE: "gasoline",
  DIESEL: "diesel",
  ELECTRIC: "electric",
  HYBRID: "hybrid",
  OTHER: "other",
} as const;
export type FuelType = (typeof FuelType)[keyof typeof FuelType];

export const PartCategory = {
  ELECTRICAL_WIRING: "electrical_wiring",
  HOSES: "hoses",
  INJECTORS: "injectors",
  ENGINE: "engine",
  TRANSMISSION: "transmission",
  BRAKES: "brakes",
  SUSPENSION: "suspension",
  ELECTRICAL: "electrical",
  BELTS: "belts",
  FILTERS: "filters",
  BATTERY: "battery",
  PLASTIC_RUBBER: "plastic_rubber",
  COOLING: "cooling",
  FUEL_SYSTEM: "fuel_system",
  RV_SYSTEMS: "rv_systems",
  OTHER: "other",
} as const;
export type PartCategory = (typeof PartCategory)[keyof typeof PartCategory];

export const PartStatus = {
  OK: "ok",
  REVIEW_SOON: "review_soon",
  URGENT: "urgent",
  REPLACED: "replaced",
} as const;
export type PartStatus = (typeof PartStatus)[keyof typeof PartStatus];

export const Criticality = {
  HIGH: "high",
  MEDIUM: "medium",
  LOW: "low",
} as const;
export type Criticality = (typeof Criticality)[keyof typeof Criticality];

export const LogType = {
  PREVENTIVE: "preventive",
  REPAIR: "repair",
  DIAGNOSIS: "diagnosis",
  INSPECTION: "inspection",
  FAILURE: "failure",
} as const;
export type LogType = (typeof LogType)[keyof typeof LogType];

export const ReminderKind = {
  DATE: "date",
  USAGE: "usage",
} as const;
export type ReminderKind = (typeof ReminderKind)[keyof typeof ReminderKind];

export const Recurrence = {
  ONCE: "once",
  MONTHLY: "monthly",
  QUARTERLY: "quarterly",
  SEMIANNUAL: "semiannual",
  ANNUAL: "annual",
} as const;
export type Recurrence = (typeof Recurrence)[keyof typeof Recurrence];

export const AlertLevel = {
  URGENT: "urgent",
  WARNING: "warning",
  INFO: "info",
} as const;
export type AlertLevel = (typeof AlertLevel)[keyof typeof AlertLevel];

export const ReadingSource = {
  MANUAL: "manual",
  LOG_ENTRY: "log_entry",
} as const;
export type ReadingSource = (typeof ReadingSource)[keyof typeof ReadingSource];

export const UnitSystem = {
  METRIC: "metric",
  IMPERIAL: "imperial",
} as const;
export type UnitSystem = (typeof UnitSystem)[keyof typeof UnitSystem];

export const MaiMessageRole = {
  USER: "user",
  ASSISTANT: "assistant",
  TOOL: "tool",
} as const;
export type MaiMessageRole = (typeof MaiMessageRole)[keyof typeof MaiMessageRole];

export const MaiProposalStatus = {
  PENDING: "pending",
  APPROVED: "approved",
  REJECTED: "rejected",
  EXPIRED: "expired",
} as const;
export type MaiProposalStatus =
  (typeof MaiProposalStatus)[keyof typeof MaiProposalStatus];

export const MaiProvider = {
  OPENAI: "openai",
  ANTHROPIC: "anthropic",
  DEEPSEEK: "deepseek",
  ALIBABA: "alibaba",
  CUSTOM: "custom",
  /**
   * No model at all: a deterministic adapter replays a scripted conversation
   * (`examples/scenarios/`). It exercises the whole pipeline, loop, tools,
   * validation, proposals and approval, without a network call.
   */
  REPLAY: "replay",
} as const;
export type MaiProvider = (typeof MaiProvider)[keyof typeof MaiProvider];
