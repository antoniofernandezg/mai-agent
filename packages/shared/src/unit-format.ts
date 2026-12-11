import { UnitSystem, UsageUnit } from "./enums.js";

const KM_PER_MILE = 1.609344;

export interface FormattedDistance {
  value: number;
  label: "km" | "mi" | "hours";
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function formatDistance(value: number, vehicleUnit: UsageUnit, system: UnitSystem): FormattedDistance {
  if (vehicleUnit === UsageUnit.HOURS) {
    return { value, label: "hours" };
  }
  if (vehicleUnit === UsageUnit.KM) {
    if (system === UnitSystem.METRIC) {
      return { value, label: "km" };
    }
    return { value: round1(value / KM_PER_MILE), label: "mi" };
  }
  if (vehicleUnit === UsageUnit.MI) {
    if (system === UnitSystem.IMPERIAL) {
      return { value, label: "mi" };
    }
    return { value: round1(value * KM_PER_MILE), label: "km" };
  }
  return { value, label: "hours" };
}

export function parseDistanceInput(input: number, vehicleUnit: UsageUnit, system: UnitSystem): number {
  if (vehicleUnit === UsageUnit.HOURS) {
    return input;
  }
  if (vehicleUnit === UsageUnit.KM) {
    if (system === UnitSystem.METRIC) return input;
    return Math.round(input * KM_PER_MILE * 10) / 10;
  }
  if (vehicleUnit === UsageUnit.MI) {
    if (system === UnitSystem.IMPERIAL) return input;
    return Math.round((input / KM_PER_MILE) * 10) / 10;
  }
  return input;
}

export function unitLabelFor(vehicleUnit: UsageUnit, system: UnitSystem): "km" | "mi" | "hours" {
  if (vehicleUnit === UsageUnit.HOURS) return "hours";
  if (vehicleUnit === UsageUnit.KM) return system === UnitSystem.METRIC ? "km" : "mi";
  return system === UnitSystem.IMPERIAL ? "mi" : "km";
}
