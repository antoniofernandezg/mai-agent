import { clsx, type ClassValue } from "clsx";
import { twMerge } from "tailwind-merge";

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs));
}

/**
 * Shared 44px control height: buttons, inputs and selects stay the same
 * height. Change this one value, not each component.
 */
export const CONTROL_HEIGHT = "h-11";
