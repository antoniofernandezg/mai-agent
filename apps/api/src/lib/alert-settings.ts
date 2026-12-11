import type { AlertSettings } from "@mai/shared";

/**
 * Alert thresholds used for the demo fleet. In the source product these are
 * per-organization settings (an administrator can tune them); the reference
 * implementation has one organization, so they are constants at the product's
 * default values. The pure alert engine takes them as an argument, which is
 * why nothing else has to change.
 */
export const ALERT_SETTINGS: AlertSettings = {
  urgentThreshold: 1.1,
  warningThreshold: 0.85,
  reminderWarningDays: 14,
};
