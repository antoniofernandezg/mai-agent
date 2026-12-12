// Loads the repository-root .env (the same loader the API uses).
import "../src/env.js";
import { PrismaClient } from "@prisma/client";
import { maiProviderSchema, type MaiProvider } from "@mai/shared";
import { encryptSecret } from "../src/lib/mai/crypto.js";
import { DEMO_ORG_ID, DEMO_USER_ID } from "../src/lib/demo-auth.js";

/**
 * Demo fleet for the reference implementation. All values are synthetic.
 *
 * Ids are fixed (not generated) on purpose: the replay scenario
 * (examples/scenarios/f-150-oil-change.json) and the curl walkthrough reference
 * them, so they must be identical on every machine and every re-seed.
 *
 * Re-running is safe and resets the demo: vehicles, parts and reminders are
 * upserted by id, log entries and odometer readings are replaced, and the
 * agent's conversations, proposals and audit rows are cleared.
 */
const ORG = DEMO_ORG_ID;
const USER = DEMO_USER_ID;

export const VEHICLES = {
  f150: "33333333-3333-4333-8333-3333333333f1",
  crv: "33333333-3333-4333-8333-3333333333c2",
  ranger: "33333333-3333-4333-8333-3333333333a3",
} as const;

export const PARTS = {
  f150EngineOil: "44444444-4444-4444-8444-444444444401",
  f150OilFilter: "44444444-4444-4444-8444-444444444402",
  f150AirFilter: "44444444-4444-4444-8444-4444444444a1",
  f150Belt: "44444444-4444-4444-8444-4444444444b1",
  f150Battery: "44444444-4444-4444-8444-4444444444c1",
  f150Hoses: "44444444-4444-4444-8444-4444444444d1",
  f150Brakes: "44444444-4444-4444-8444-4444444444e1",
  f150Plugs: "44444444-4444-4444-8444-4444444444f1",
  crvEngineOil: "44444444-4444-4444-8444-444444444403",
  crvOilFilter: "44444444-4444-4444-8444-444444444404",
  crvCabinFilter: "44444444-4444-4444-8444-4444444444a2",
  crvBattery: "44444444-4444-4444-8444-4444444444c2",
  rangerBelt: "44444444-4444-4444-8444-4444444444b2",
  rangerAirFilter: "44444444-4444-4444-8444-4444444444a3",
  rangerBattery: "44444444-4444-4444-8444-4444444444c3",
} as const;

const REMINDERS = {
  f150TireRotation: "55555555-5555-4555-8555-555555555501",
  f150Inspection: "55555555-5555-4555-8555-555555555502",
  crvCabinFilter: "55555555-5555-4555-8555-555555555503",
  rangerOil: "55555555-5555-4555-8555-555555555504",
  crvBattery: "55555555-5555-4555-8555-555555555505",
} as const;

const prisma = new PrismaClient();

async function seedFleet() {
  // Three vehicles, three units, so unit handling is visible in the demo.
  const vehicles = [
    {
      id: VEHICLES.f150,
      name: "F-150",
      make: "Ford",
      model: "F-150 XLT",
      year: 2018,
      type: "pickup_truck" as const,
      fuel: "gasoline" as const,
      unit: "mi" as const,
      currentUsage: 81250,
      color: "Blue",
      licensePlate: null,
      notes: "Daily driver. Tows a small utility trailer twice a year.",
    },
    {
      id: VEHICLES.crv,
      name: "CR-V",
      make: "Honda",
      model: "CR-V EX",
      year: 2016,
      type: "suv" as const,
      fuel: "gasoline" as const,
      unit: "km" as const,
      currentUsage: 96540,
      color: "White",
      licensePlate: null,
      notes: null,
    },
    {
      id: VEHICLES.ranger,
      name: "Ranger",
      make: "Polaris",
      model: "Ranger XP 1000",
      year: 2021,
      type: "offroad" as const,
      fuel: "gasoline" as const,
      unit: "hours" as const,
      currentUsage: 412.5,
      color: null,
      licensePlate: null,
      notes: "Tracked in engine hours.",
    },
  ];
  for (const v of vehicles) {
    const { id, ...data } = v;
    await prisma.vehicle.upsert({
      where: { id },
      update: data,
      create: { ...data, id, orgId: ORG, createdBy: USER },
    });
  }

  // Wear items with a replacement cycle in the vehicle's own unit. A few are
  // deliberately overdue or worn so the alert engine has something to say.
  const parts = [
    { id: PARTS.f150EngineOil, vehicleId: VEHICLES.f150, name: "Engine Oil", category: "engine" as const, criticality: "high" as const, cycleValue: 5000, timeCycleMonths: 6, usageAtLastService: 74800, lastServiceDate: "2025-08-14" },
    { id: PARTS.f150OilFilter, vehicleId: VEHICLES.f150, name: "Oil Filter", category: "filters" as const, criticality: "medium" as const, cycleValue: 5000, timeCycleMonths: 6, usageAtLastService: 74800, lastServiceDate: "2025-08-14" },
    { id: PARTS.f150AirFilter, vehicleId: VEHICLES.f150, name: "Engine Air Filter", category: "filters" as const, criticality: "medium" as const, cycleValue: 30000, timeCycleMonths: 24, usageAtLastService: 60100, lastServiceDate: "2024-05-02" },
    { id: PARTS.f150Belt, vehicleId: VEHICLES.f150, name: "Serpentine Belt", category: "belts" as const, criticality: "medium" as const, cycleValue: 90000, timeCycleMonths: 60, usageAtLastService: 71000, lastServiceDate: "2025-05-20" },
    { id: PARTS.f150Battery, vehicleId: VEHICLES.f150, name: "12V Battery", category: "battery" as const, criticality: "high" as const, cycleValue: null, timeCycleMonths: 48, usageAtLastService: null, lastServiceDate: "2023-11-05" },
    { id: PARTS.f150Hoses, vehicleId: VEHICLES.f150, name: "Radiator Hoses", category: "hoses" as const, criticality: "high" as const, cycleValue: 60000, timeCycleMonths: 60, usageAtLastService: 12000, lastServiceDate: "2022-03-20" },
    { id: PARTS.f150Brakes, vehicleId: VEHICLES.f150, name: "Brake Pads (front)", category: "brakes" as const, criticality: "high" as const, cycleValue: 35000, timeCycleMonths: null, usageAtLastService: 50000, lastServiceDate: "2024-01-18" },
    { id: PARTS.f150Plugs, vehicleId: VEHICLES.f150, name: "Spark Plugs", category: "electrical" as const, criticality: "low" as const, cycleValue: 100000, timeCycleMonths: null, usageAtLastService: 74800, lastServiceDate: "2025-08-14" },
    { id: PARTS.crvEngineOil, vehicleId: VEHICLES.crv, name: "Engine Oil", category: "engine" as const, criticality: "high" as const, cycleValue: 8000, timeCycleMonths: 6, usageAtLastService: 88200, lastServiceDate: "2026-01-20" },
    { id: PARTS.crvOilFilter, vehicleId: VEHICLES.crv, name: "Oil Filter", category: "filters" as const, criticality: "medium" as const, cycleValue: 8000, timeCycleMonths: 6, usageAtLastService: 88200, lastServiceDate: "2026-01-20" },
    { id: PARTS.crvCabinFilter, vehicleId: VEHICLES.crv, name: "Cabin Air Filter", category: "filters" as const, criticality: "low" as const, cycleValue: 20000, timeCycleMonths: 12, usageAtLastService: 64000, lastServiceDate: "2025-03-10" },
    { id: PARTS.crvBattery, vehicleId: VEHICLES.crv, name: "12V Battery", category: "battery" as const, criticality: "high" as const, cycleValue: null, timeCycleMonths: 36, usageAtLastService: null, lastServiceDate: "2026-07-02" },
    { id: PARTS.rangerBelt, vehicleId: VEHICLES.ranger, name: "Drive Belt", category: "belts" as const, criticality: "medium" as const, cycleValue: 200, timeCycleMonths: null, usageAtLastService: 390, lastServiceDate: "2026-10-02" },
    { id: PARTS.rangerAirFilter, vehicleId: VEHICLES.ranger, name: "Air Filter", category: "filters" as const, criticality: "medium" as const, cycleValue: 100, timeCycleMonths: null, usageAtLastService: 350, lastServiceDate: "2026-09-15" },
    { id: PARTS.rangerBattery, vehicleId: VEHICLES.ranger, name: "12V Battery", category: "battery" as const, criticality: "high" as const, cycleValue: null, timeCycleMonths: 24, usageAtLastService: null, lastServiceDate: "2024-06-01" },
  ];
  for (const p of parts) {
    const { id, lastServiceDate, ...data } = p;
    const row = {
      ...data,
      lastServiceDate: lastServiceDate ? new Date(lastServiceDate) : null,
      status: "ok" as const,
      partNumber: null,
      notes: null,
    };
    await prisma.part.upsert({
      where: { id },
      update: row,
      create: { ...row, id, orgId: ORG, createdBy: USER },
    });
  }

  const reminders = [
    { id: REMINDERS.f150TireRotation, vehicleId: VEHICLES.f150, description: "Rotate tires", kind: "date" as const, dueDate: "2026-12-20", recurrence: "quarterly" as const, dueUsageValue: null, recurEveryValue: null },
    { id: REMINDERS.f150Inspection, vehicleId: VEHICLES.f150, description: "State safety inspection", kind: "date" as const, dueDate: "2026-11-30", recurrence: "annual" as const, dueUsageValue: null, recurEveryValue: null },
    { id: REMINDERS.crvCabinFilter, vehicleId: VEHICLES.crv, description: "Replace cabin air filter", kind: "date" as const, dueDate: "2027-01-15", recurrence: "once" as const, dueUsageValue: null, recurEveryValue: null },
    { id: REMINDERS.rangerOil, vehicleId: VEHICLES.ranger, description: "Change engine oil", kind: "usage" as const, dueDate: null, recurrence: "once" as const, dueUsageValue: 420, recurEveryValue: 100 },
    { id: REMINDERS.crvBattery, vehicleId: VEHICLES.crv, description: "Test 12V battery before winter", kind: "date" as const, dueDate: "2027-01-01", recurrence: "annual" as const, dueUsageValue: null, recurEveryValue: null },
  ];
  for (const r of reminders) {
    const { id, dueDate, ...data } = r;
    const row = { ...data, dueDate: dueDate ? new Date(dueDate) : null, active: true, completedAt: null };
    await prisma.reminder.upsert({
      where: { id },
      update: row,
      create: { ...row, id, orgId: ORG, createdBy: USER },
    });
  }

  await prisma.logEntry.deleteMany({ where: { orgId: ORG } });
  await prisma.logEntry.createMany({
    data: [
      { vehicleId: VEHICLES.f150, date: "2026-10-02", type: "preventive", description: "Tire rotation and brake inspection", usageValue: 79300, costCents: 0, partId: null },
      { vehicleId: VEHICLES.f150, date: "2025-08-14", type: "preventive", description: "Oil and filter change", usageValue: 74800, costCents: 8900, partId: PARTS.f150EngineOil },
      { vehicleId: VEHICLES.f150, date: "2025-05-20", type: "repair", description: "Replaced serpentine belt", usageValue: 71000, costCents: 18500, partId: PARTS.f150Belt },
      { vehicleId: VEHICLES.f150, date: "2024-01-18", type: "preventive", description: "Front brake pads replaced", usageValue: 50000, costCents: 32000, partId: PARTS.f150Brakes },
      { vehicleId: VEHICLES.crv, date: "2026-01-20", type: "preventive", description: "Oil and filter change", usageValue: 88200, costCents: 7500, partId: PARTS.crvEngineOil },
      { vehicleId: VEHICLES.crv, date: "2025-03-10", type: "preventive", description: "Cabin air filter replaced", usageValue: 64000, costCents: 4200, partId: PARTS.crvCabinFilter },
      { vehicleId: VEHICLES.crv, date: "2025-11-08", type: "diagnosis", description: "Squeal on cold start: belt and tensioner checked, no fault found", usageValue: 84100, costCents: 0, partId: null },
      { vehicleId: VEHICLES.crv, date: "2026-07-02", type: "repair", description: "Replaced 12V battery", usageValue: 93200, costCents: 18900, partId: PARTS.crvBattery },
      { vehicleId: VEHICLES.ranger, date: "2026-09-15", type: "preventive", description: "Air filter removed and cleaned", usageValue: 350, costCents: 0, partId: PARTS.rangerAirFilter },
      { vehicleId: VEHICLES.ranger, date: "2026-10-02", type: "preventive", description: "Engine oil and filter change", usageValue: 390, costCents: 6500, partId: null },
    ].map((l) => ({ ...l, date: new Date(l.date), costCents: BigInt(l.costCents), orgId: ORG, currency: "USD", mechanic: l.type === "repair" || l.type === "preventive" ? "Hillside Auto" : null, createdBy: USER })),
  });

  await prisma.odometerReading.deleteMany({ where: { orgId: ORG } });
  await prisma.odometerReading.createMany({
    data: [
      { vehicleId: VEHICLES.f150, value: 81250, readingDate: new Date("2026-12-01"), source: "manual" as const },
      { vehicleId: VEHICLES.crv, value: 96540, readingDate: new Date("2026-12-03"), source: "manual" as const },
      { vehicleId: VEHICLES.ranger, value: 412.5, readingDate: new Date("2026-12-05"), source: "manual" as const },
    ].map((r) => ({ ...r, orgId: ORG, createdBy: USER })),
  });

  // A true demo reset: the fleet above plus an empty agent history, so a fresh
  // seed always starts from the same place (no proposals, no audit rows).
  // Order matters: messages and proposals belong to conversations.
  await prisma.maiMessage.deleteMany({ where: { conversation: { orgId: ORG } } });
  await prisma.maiProposal.deleteMany({ where: { orgId: ORG } });
  await prisma.maiConversation.deleteMany({ where: { orgId: ORG } });
  await prisma.maiAuditEvent.deleteMany({ where: { orgId: ORG } });

  return { vehicles: vehicles.length, parts: parts.length, reminders: reminders.length };
}

/**
 * The agent's provider configuration comes from .env: provider, base URL and
 * model always follow it; a stored API key is only replaced when MAI_API_KEY
 * is set, so a key entered in the settings screen survives a re-seed. A
 * cleared key (keyless custom setups) is repaired with the placeholder, so a
 * re-seed always leaves a working demo.
 */
async function seedMaiConfig() {
  const parsed = maiProviderSchema.safeParse(process.env.MAI_PROVIDER || "replay");
  if (!parsed.success) {
    throw new Error(`MAI_PROVIDER "${process.env.MAI_PROVIDER}" is not a known provider`);
  }
  const provider: MaiProvider = parsed.data;
  const envKey = process.env.MAI_API_KEY?.trim() ?? "";
  const common = {
    provider,
    model: process.env.MAI_MODEL?.trim() || null,
    baseUrl: provider === "custom" ? process.env.MAI_BASE_URL?.trim() || null : null,
    enabled: true,
    updatedBy: USER,
  };
  const existing = await prisma.maiConfig.findUnique({ where: { orgId: ORG } });
  // A key must exist for the agent to count as enabled, even for providers
  // that never use one (replay) or keyless local servers. An existing key is
  // kept (settings survive re-seeds); a cleared one is repaired.
  const apiKeyEncrypted =
    envKey || !existing || !existing.apiKeyEncrypted
      ? encryptSecret(envKey || "replay-no-key")
      : undefined;
  await prisma.maiConfig.upsert({
    where: { orgId: ORG },
    update: { ...common, ...(apiKeyEncrypted !== undefined ? { apiKeyEncrypted } : {}) },
    create: {
      orgId: ORG,
      ...common,
      apiKeyEncrypted: encryptSecret(envKey || "replay-no-key"),
    },
  });
  return provider;
}

async function main() {
  const counts = await seedFleet();
  const provider = await seedMaiConfig();
  console.log(
    `Seeded demo fleet: ${counts.vehicles} vehicles, ${counts.parts} parts, ${counts.reminders} reminders, 10 log entries. MAI provider: ${provider}.`,
  );
}

main()
  .catch((err) => {
    console.error(err);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
