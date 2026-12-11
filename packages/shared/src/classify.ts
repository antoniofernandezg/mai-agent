import { PartCategory, UsageUnit } from "./enums.js";

export interface ClassifyInput {
  category: string | null | undefined;
  name: string | null | undefined;
}

export interface ClassifyResult {
  core: boolean;
  category: PartCategory | null;
}

export interface DefaultCycle {
  cycleKm: number | null;
  cycleMi: number | null;
  cycleHours: number | null;
  timeCycleMonths: number | null;
}

export const DEFAULT_CYCLES: Record<PartCategory, DefaultCycle> = {
  [PartCategory.ELECTRICAL_WIRING]: { cycleKm: 150000, cycleMi: 93000, cycleHours: null, timeCycleMonths: 120 },
  [PartCategory.HOSES]: { cycleKm: 80000, cycleMi: 50000, cycleHours: null, timeCycleMonths: 48 },
  [PartCategory.PLASTIC_RUBBER]: { cycleKm: 100000, cycleMi: 62000, cycleHours: null, timeCycleMonths: 72 },
  [PartCategory.BATTERY]: { cycleKm: null, cycleMi: null, cycleHours: null, timeCycleMonths: 36 },
  [PartCategory.BELTS]: { cycleKm: 60000, cycleMi: 37000, cycleHours: null, timeCycleMonths: 48 },
  [PartCategory.ELECTRICAL]: { cycleKm: null, cycleMi: null, cycleHours: null, timeCycleMonths: 120 },
  [PartCategory.COOLING]: { cycleKm: 100000, cycleMi: 62000, cycleHours: null, timeCycleMonths: 60 },
  [PartCategory.FUEL_SYSTEM]: { cycleKm: 100000, cycleMi: 62000, cycleHours: null, timeCycleMonths: 60 },
  [PartCategory.BRAKES]: { cycleKm: 40000, cycleMi: 25000, cycleHours: null, timeCycleMonths: 24 },
  [PartCategory.SUSPENSION]: { cycleKm: 80000, cycleMi: 50000, cycleHours: null, timeCycleMonths: 60 },
  [PartCategory.RV_SYSTEMS]: { cycleKm: null, cycleMi: null, cycleHours: null, timeCycleMonths: 60 },
  [PartCategory.INJECTORS]: { cycleKm: 120000, cycleMi: 75000, cycleHours: null, timeCycleMonths: null },
  [PartCategory.ENGINE]: { cycleKm: null, cycleMi: null, cycleHours: null, timeCycleMonths: null },
  [PartCategory.TRANSMISSION]: { cycleKm: 60000, cycleMi: 37000, cycleHours: null, timeCycleMonths: 48 },
  [PartCategory.FILTERS]: { cycleKm: 20000, cycleMi: 12000, cycleHours: null, timeCycleMonths: 12 },
  [PartCategory.OTHER]: { cycleKm: null, cycleMi: null, cycleHours: null, timeCycleMonths: null },
};

export const CORE_CATEGORIES: PartCategory[] = [
  PartCategory.ELECTRICAL_WIRING,
  PartCategory.HOSES,
  PartCategory.PLASTIC_RUBBER,
  PartCategory.BATTERY,
  PartCategory.BELTS,
  PartCategory.ELECTRICAL,
  PartCategory.COOLING,
  PartCategory.FUEL_SYSTEM,
  PartCategory.BRAKES,
  PartCategory.SUSPENSION,
  PartCategory.RV_SYSTEMS,
];

// Tracker category set (fixed by requirement): rv_systems is EXCLUDED from
// tracking — its parts fold into `other` for category alerts (see rollupCategory).
export const TRACKED_CATEGORIES: PartCategory[] = [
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
  PartCategory.OTHER,
];

export const TRACKER_EXCLUDED: PartCategory[] = [PartCategory.RV_SYSTEMS];

export function rollupCategory(category: PartCategory): PartCategory {
  return category === PartCategory.RV_SYSTEMS ? PartCategory.OTHER : category;
}

interface CategoryRule {
  category: PartCategory;
  keywords: string[];
}

const CATEGORY_RULES: CategoryRule[] = [
  {
    category: PartCategory.RV_SYSTEMS,
    keywords: [
      "propane",
      "regulator",
      "lp gas",
      "lpg",
      "water hose",
      "roof seal",
      "slide-out seal",
      "slide out seal",
      "rv water",
      "sewer",
      "black tank",
      "grey tank",
      "gray tank",
    ],
  },
  {
    category: PartCategory.ELECTRICAL_WIRING,
    keywords: [
      "wiring",
      "harness",
      "battery cable",
      "spark plug wire",
      "trailer wiring",
      "jumper",
    ],
  },
  {
    category: PartCategory.HOSES,
    keywords: [
      "hose",
      "fluid line",
      "coolant line",
      "vacuum line",
      "hydraulic line",
    ],
  },
  {
    category: PartCategory.PLASTIC_RUBBER,
    keywords: [
      "connector",
      "clip",
      "grommet",
      "weatherstrip",
      "weather strip",
      "weather seal",
      "door seal",
    ],
  },
  {
    category: PartCategory.BATTERY,
    keywords: ["battery"],
  },
  {
    category: PartCategory.BELTS,
    keywords: ["belt", "serpentine", "timing belt", "drive belt", "cvt belt"],
  },
  {
    category: PartCategory.ELECTRICAL,
    keywords: ["fuse", "relay", "sensor"],
  },
  {
    category: PartCategory.COOLING,
    keywords: ["radiator", "thermostat", "water pump", "heater core"],
  },
  {
    category: PartCategory.FUEL_SYSTEM,
    keywords: ["fuel pump", "fuel filter", "fuel tank", "fuel line", "fuel injector"],
  },
  {
    category: PartCategory.BRAKES,
    keywords: [
      "brake line",
      "brake hose",
      "trailer brake",
      "brake caliper",
      "brake pad",
      "brake shoe",
      "brake rotor",
      "brake drum",
    ],
  },
  {
    category: PartCategory.SUSPENSION,
    keywords: [
      "shock",
      "strut",
      "ball joint",
      "control arm",
      "tie rod",
      "sway bar",
      "leaf spring",
      "coil spring",
    ],
  },
];

const NON_CORE_KEYWORDS = [
  "body panel",
  "trim",
  "seat",
  "glass",
  "mirror",
  "wheel",
  "tire",
  "exhaust",
  "muffler",
  "piston",
  "crankshaft",
  "camshaft",
  "valve",
  "cylinder head",
  "engine block",
  "fastener",
  "bolt",
  "screw",
  "nut",
  "decal",
  "emblem",
  "label",
  "audio",
  "speaker",
  "radio",
  "entertainment",
  "lamp",
  "headlight",
  "taillight",
  "carpet",
  "floor mat",
  "console",
  "door panel",
  "bumper",
  "fender",
  "hood",
  "grille",
];

function normalize(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9\s-]/g, " ").replace(/\s+/g, " ").trim();
}

export function isCoreCategory(category: PartCategory): boolean {
  return CORE_CATEGORIES.includes(category);
}

export function classifyPart(input: ClassifyInput): ClassifyResult {
  const name = normalize(input.name ?? "");
  const categoryPath = normalize(input.category ?? "");

  const haystack = `${name} ${categoryPath}`;

  for (const nonCore of NON_CORE_KEYWORDS) {
    if (haystack.includes(nonCore)) {
      return { core: false, category: null };
    }
  }

  for (const rule of CATEGORY_RULES) {
    for (const keyword of rule.keywords) {
      if (haystack.includes(keyword)) {
        return { core: true, category: rule.category };
      }
    }
  }

  return { core: false, category: null };
}
