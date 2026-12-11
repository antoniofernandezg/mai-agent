import { z } from "zod";
import type { MaiProvider } from "@mai/shared";
import {
  createVehicleSchema,
  createPartSchema,
  createReminderSchema,
  createLogSchema,
  odometerReadingSchema,
  updatePartSchema,
  updateVehicleSchema,
  VEHICLE_TYPE_LIST,
  classifyPart,
  isIsoDate,
  parseFlexibleDate,
} from "@mai/shared";
import type { PrismaClient } from "@prisma/client";
import type { MaiToolDef } from "./types.js";
import { MAI_PROVIDERS } from "./providers.js";
import { SEARCH_TOOL_DEF } from "./search.js";
import { appSearchEnabled } from "./websearch.js";
import { computeVehicleAlerts } from "../vehicle-alerts.js";

// --- Tool declarations -------------------------------------------------------

export const MAI_TOOL_DEFS: MaiToolDef[] = [
  {
    name: "list_vehicles",
    description:
      "List the vehicles in the fleet (id, name, make/model/year, type, odometer, unit). Call this first to identify which vehicle the user means.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "get_vehicle",
    description:
      "Get one vehicle's details: profile, tracked parts, the last 5 service log entries and the last 10 odometer readings.",
    parameters: {
      type: "object",
      properties: {
        vehicleId: { type: "string", description: "Vehicle id from list_vehicles. Omit to use the conversation's vehicle." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_vehicle_parts",
    description:
      "List the tracked wear parts of one vehicle with status, usage, replacement cycles and criticality.",
    parameters: {
      type: "object",
      properties: {
        vehicleId: { type: "string", description: "Vehicle id from list_vehicles. Omit to use the conversation's vehicle." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_vehicle_alerts",
      description:
        "Get the computed maintenance alerts (urgent/warning/info) for one vehicle: overdue part categories (wiring, hoses, brakes, battery, etc. with worst part named), upcoming reminders, worn items.",
    parameters: {
      type: "object",
      properties: {
        vehicleId: { type: "string", description: "Vehicle id from list_vehicles. Omit to use the conversation's vehicle." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "get_reminders",
    description: "List the open (not completed) maintenance reminders of the fleet, with vehicle and due date/usage.",
    parameters: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "propose_actions",
    description:
      "Propose changes for the user to approve (you can NEVER write data directly). One call may bundle several actions. The user sees an approval card and may approve or reject.",
    parameters: {
      type: "object",
      properties: {
        actions: {
          type: "array",
          minItems: 1,
          maxItems: 10,
          items: {
            type: "object",
            properties: {
              type: {
                type: "string",
                enum: [
                  "create_vehicle",
                  "update_vehicle",
                  "add_odometer_reading",
                  "create_part",
                  "update_part",
                  "create_reminder",
                  "create_log_entry",
                ],
              },
              data: {
                type: "object",
                // Shared with the system prompt (one derived constant), and
                // vehicleTypeSchema derives from the same enum — so this
                // description cannot advertise a 'type' validation would reject.
                description: `Action payload (fields per action type). create_vehicle/update_vehicle 'type' must be one of: ${VEHICLE_TYPE_LIST} — NEVER default to car when the user named a UTV/ATV/off-road machine, RV, or truck. Towables (travel trailers, fifth wheels, utility trailers) are 'travel_trailer'/'fifth_wheel'/'utility_trailer', NEVER 'camper_rv' (drivable motorhomes only), and get no engine/drivetrain parts.`,
              },
            },
            required: ["type", "data"],
            additionalProperties: false,
          },
        },
      },
      required: ["actions"],
      additionalProperties: false,
    },
  },
];

/**
 * Tools declared to the model, scoped by capability: providers without
 * built-in web search still get `search_maintenance_specs` when an app-side
 * search provider is configured (websearch.ts), so a local model server can
 * do real OEM lookups too.
 */
export function toolsForEndpoint(provider: MaiProvider): MaiToolDef[] {
  const tools = [...MAI_TOOL_DEFS];
  if (MAI_PROVIDERS[provider]?.webSearch || appSearchEnabled()) tools.push(SEARCH_TOOL_DEF);
  return tools;
}

// --- Tool execution ----------------------------------------------------------

export type MaiToolContext = {
  prisma: PrismaClient;
  orgId: string;
  /** Conversation-level vehicle (fallback when a tool call omits vehicleId). */
  vehicleId?: string | null;
};

const vehicleArgsSchema = z
  .object({ vehicleId: z.string().uuid().optional() })
  .strict();

type ToolResult = Record<string, unknown>;

function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

async function resolveVehicleId(
  ctx: MaiToolContext,
  rawArgs: unknown,
): Promise<string | null> {
  const args = vehicleArgsSchema.safeParse(rawArgs ?? {});
  const id = args.success ? (args.data.vehicleId ?? ctx.vehicleId ?? null) : (ctx.vehicleId ?? null);
  if (!id) return null;
  const vehicle = await ctx.prisma.vehicle.findFirst({
    where: { id, orgId: ctx.orgId, deletedAt: null },
    select: { id: true },
  });
  return vehicle ? id : null;
}

/** Execute an org-scoped read tool. Returns a compact JSON-ready object. */
export async function executeReadTool(
  ctx: MaiToolContext,
  name: string,
  rawArgs: unknown,
): Promise<ToolResult> {
  switch (name) {
    case "list_vehicles": {
      const rows = await ctx.prisma.vehicle.findMany({
        where: { orgId: ctx.orgId, deletedAt: null },
        orderBy: { createdAt: "asc" },
        take: 100,
        select: {
          id: true, name: true, make: true, model: true, year: true,
          type: true, unit: true, currentUsage: true,
        },
      });
      return {
        vehicles: rows.map((v) => ({
          id: v.id,
          name: v.name,
          make: v.make,
          model: v.model,
          year: v.year,
          type: v.type,
          odometer: num(v.currentUsage),
          unit: v.unit,
        })),
      };
    }

    case "get_vehicle":
    case "get_vehicle_parts": {
      const vehicleId = await resolveVehicleId(ctx, rawArgs);
      if (!vehicleId) return { error: "vehicle_not_found" };
      const vehicle = await ctx.prisma.vehicle.findFirst({
        where: { id: vehicleId, orgId: ctx.orgId, deletedAt: null },
      });
      if (!vehicle) return { error: "vehicle_not_found" };

      const parts = await ctx.prisma.part.findMany({
        where: { vehicleId, orgId: ctx.orgId, deletedAt: null },
        orderBy: { name: "asc" },
      });
      const projected = parts.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        status: p.status,
        partNumber: p.partNumber,
        criticality: p.criticality,
        odometerAtLastService: num(p.usageAtLastService),
        cycle: num(p.cycleValue),
        timeCycleMonths: p.timeCycleMonths,
        unit: vehicle.unit,
        lastServiceDate: p.lastServiceDate ? p.lastServiceDate.toISOString().slice(0, 10) : null,
        notes: p.notes,
      }));

      if (name === "get_vehicle_parts") return { vehicleId, unit: vehicle.unit, parts: projected };

      const logs = await ctx.prisma.logEntry.findMany({
        where: { vehicleId, orgId: ctx.orgId, deletedAt: null },
        orderBy: { date: "desc" },
        take: 5,
        select: { id: true, date: true, type: true, description: true, usageValue: true, costCents: true },
      });
      const readings = await ctx.prisma.odometerReading.findMany({
        where: { vehicleId, orgId: ctx.orgId },
        orderBy: { readingDate: "desc" },
        take: 10,
        select: { value: true, readingDate: true },
      });
      return {
        vehicleId,
        vehicle: {
          id: vehicle.id,
          name: vehicle.name,
          make: vehicle.make,
          model: vehicle.model,
          year: vehicle.year,
          type: vehicle.type,
          fuel: vehicle.fuel,
          unit: vehicle.unit,
          odometer: num(vehicle.currentUsage),
          vin: vehicle.vin,
          licensePlate: vehicle.licensePlate,
          notes: vehicle.notes,
        },
        parts: projected,
        recentLogs: logs.map((l) => ({
          id: l.id,
          date: l.date.toISOString().slice(0, 10),
          type: l.type,
          description: l.description,
          usageValue: num(l.usageValue),
          costCents: num(l.costCents),
        })),
        odometerReadings: readings.map((r) => ({
          value: num(r.value),
          date: r.readingDate.toISOString().slice(0, 10),
        })),
      };
    }

    case "get_vehicle_alerts": {
      const vehicleId = await resolveVehicleId(ctx, rawArgs);
      if (!vehicleId) return { error: "vehicle_not_found" };
      // Same computation the demo API uses (lib/vehicle-alerts.ts): one
      // implementation of the alert engine for the model and for the UI.
      const result = await computeVehicleAlerts(ctx.prisma, ctx.orgId, vehicleId);
      return result ?? { error: "vehicle_not_found" };
    }

    case "get_reminders": {
      const rows = await ctx.prisma.reminder.findMany({
        where: { orgId: ctx.orgId, active: true, completedAt: null },
        orderBy: { createdAt: "desc" },
        take: 50,
        include: { vehicle: { select: { name: true, unit: true } } },
      });
      return {
        reminders: rows.map((r) => ({
          id: r.id,
          vehicleId: r.vehicleId,
          vehicleName: r.vehicle.name,
          description: r.description,
          kind: r.kind,
          dueDate: r.dueDate ? r.dueDate.toISOString().slice(0, 10) : null,
          dueUsageValue: num(r.dueUsageValue),
          recurEveryValue: num(r.recurEveryValue),
          unit: r.vehicle.unit,
        })),
      };
    }

    default:
      return { error: "unknown_tool" };
  }
}

// --- Proposed actions (validated against the domain's Zod schemas) -----------

export const MAI_ACTION_TYPES = [
  "create_vehicle",
  "update_vehicle",
  "add_odometer_reading",
  "create_part",
  "update_part",
  "create_reminder",
  "create_log_entry",
] as const;

export type MaiActionType = (typeof MAI_ACTION_TYPES)[number];

// Schemas that already carry `vehicleId` are validated whole (keeping their
// refinements); ones whose REST counterpart takes the id from the URL get it
// injected here.
const dataSchemas = {
  create_vehicle: createVehicleSchema,
  update_vehicle: updateVehicleSchema,
  add_odometer_reading: odometerReadingSchema,
  create_part: createPartSchema,
  update_part: updatePartSchema,
  create_reminder: createReminderSchema,
  create_log_entry: createLogSchema,
} as const;

export const proposedActionSchema = z.object({
  type: z.enum(MAI_ACTION_TYPES),
  data: z.record(z.unknown()),
});

export type ProposedAction = z.infer<typeof proposedActionSchema>;

export type ValidatedAction =
  | { type: "create_vehicle"; data: z.infer<typeof dataSchemas.create_vehicle> }
  | { type: "update_vehicle"; vehicleId: string; data: z.infer<typeof dataSchemas.update_vehicle> }
  | { type: "add_odometer_reading"; vehicleId: string; data: z.infer<typeof dataSchemas.add_odometer_reading> }
  | { type: "create_part"; vehicleId: string; data: z.infer<typeof dataSchemas.create_part> }
  | { type: "update_part"; partId: string; data: z.infer<typeof dataSchemas.update_part> }
  | { type: "create_reminder"; vehicleId: string; data: z.infer<typeof dataSchemas.create_reminder> }
  | { type: "create_log_entry"; vehicleId: string; data: z.infer<typeof dataSchemas.create_log_entry> };

const uuid = z.string().uuid();

/** Schema fields that carry a calendar date — flexible-parse + hint targets. */
const DATE_FIELDS = new Set(["date", "readingDate", "dueDate"]);

function issuesOf(err: z.ZodError): string[] {
  return err.issues.map((i) => {
    const base = `${i.path.join(".")}: ${i.message}`;
    const leaf = i.path[i.path.length - 1];
    if (typeof leaf === "string" && DATE_FIELDS.has(leaf)) {
      return (
        base +
        ' — use ISO-8601 YYYY-MM-DD (e.g. "2026-06-17"). Written forms like "17-jun-2026" or "17 junio 2026" ' +
        "are auto-converted; this value could not be parsed, so send the ISO form."
      );
    }
    return base;
  });
}

/**
 * Free-form dates ("17-jun-2026", "17 junio 2026") are coerced to ISO before
 * the strict schemas run — the model never has to guess the format. Values
 * that cannot be parsed are left as-is so the schema rejects them with the
 * hint above; nothing misparsed ever reaches a Date column.
 */
function coerceDateFields(data: Record<string, unknown>): Record<string, unknown> {
  const out = { ...data };
  for (const key of DATE_FIELDS) {
    const v = out[key];
    if (typeof v === "string" && !isIsoDate(v)) {
      const parsed = parseFlexibleDate(v);
      if (parsed) out[key] = parsed;
    }
  }
  return out;
}

/**
 * Validate one proposed action against the same Zod schemas the REST routes
 * use. Returns a discriminated union or a field-level error list (returned to
 * the model so it can correct itself).
 */
export function validateAction(action: ProposedAction):
  | { ok: true; action: ValidatedAction }
  | { ok: false; errors: string[] } {
  const data = coerceDateFields((action.data ?? {}) as Record<string, unknown>);

  switch (action.type) {
    case "create_vehicle": {
      const r = dataSchemas.create_vehicle.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "create_vehicle", data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
    case "update_vehicle": {
      const vehicleId = uuid.safeParse(data.vehicleId);
      if (!vehicleId.success) return { ok: false, errors: ["vehicleId: must be a vehicle id (uuid)"] };
      // The odometer is not a profile field: reject it with a pointer to the
      // one action that enforces the rollback rule and writes a reading row.
      if (data.currentUsage !== undefined) {
        return {
          ok: false,
          errors: [
            "currentUsage: cannot be set via update_vehicle — use add_odometer_reading so the rollback rule and reading row apply",
          ],
        };
      }
      const r = dataSchemas.update_vehicle.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "update_vehicle", vehicleId: vehicleId.data, data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
    case "add_odometer_reading": {
      const vehicleId = uuid.safeParse(data.vehicleId);
      if (!vehicleId.success) return { ok: false, errors: ["vehicleId: must be a vehicle id (uuid)"] };
      const r = dataSchemas.add_odometer_reading.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "add_odometer_reading", vehicleId: vehicleId.data, data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
    case "create_part": {
      const r = dataSchemas.create_part.safeParse(data);
      if (!r.success) return { ok: false, errors: issuesOf(r.error) };
      // Guardrail: omitted category → classify from the name (same spirit as
      // the parts import path).
      if (data.category === undefined) {
        const cls = classifyPart({ name: r.data.name, category: r.data.partNumber ?? null });
        if (cls.category) r.data.category = cls.category;
      }
      return { ok: true, action: { type: "create_part", vehicleId: r.data.vehicleId, data: r.data } };
    }
    case "update_part": {
      const partId = uuid.safeParse(data.partId);
      if (!partId.success) return { ok: false, errors: ["partId: must be a part id (uuid)"] };
      const r = dataSchemas.update_part.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "update_part", partId: partId.data, data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
    case "create_reminder": {
      const r = dataSchemas.create_reminder.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "create_reminder", vehicleId: r.data.vehicleId, data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
    case "create_log_entry": {
      const r = dataSchemas.create_log_entry.safeParse(data);
      return r.success
        ? { ok: true, action: { type: "create_log_entry", vehicleId: r.data.vehicleId, data: r.data } }
        : { ok: false, errors: issuesOf(r.error) };
    }
  }
}

export function validateProposedActions(actions: ProposedAction[]):
  | { ok: true; actions: ValidatedAction[] }
  | { ok: false; errors: string[] } {
  const validated: ValidatedAction[] = [];
  const errors: string[] = [];
  actions.forEach((a, idx) => {
    const r = validateAction(a);
    if (r.ok) validated.push(r.action);
    else errors.push(...r.errors.map((e) => `actions[${idx}].${e}`));
  });
  return errors.length ? { ok: false, errors } : { ok: true, actions: validated };
}
