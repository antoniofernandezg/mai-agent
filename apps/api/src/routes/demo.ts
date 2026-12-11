import type { FastifyInstance, FastifyReply } from "fastify";
import { prisma } from "../lib/prisma.js";
import { computeVehicleAlerts } from "../lib/vehicle-alerts.js";

/**
 * Read-only view of the demo fleet. It exists so the effect of an approved
 * proposal can be seen without the agent: the same rows the tools read.
 */
function num(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function day(d: Date | null): string | null {
  return d ? d.toISOString().slice(0, 10) : null;
}

// Prisma Decimal/BigInt values do not serialize to JSON, so every row is
// mapped to plain numbers before it leaves the route.
const vehicleRow = (v: {
  id: string;
  name: string;
  make: string | null;
  model: string | null;
  year: number | null;
  type: string;
  fuel: string;
  unit: string;
  currentUsage: unknown;
  licensePlate: string | null;
  notes: string | null;
}) => ({
  id: v.id,
  name: v.name,
  make: v.make,
  model: v.model,
  year: v.year,
  type: v.type,
  fuel: v.fuel,
  unit: v.unit,
  currentUsage: num(v.currentUsage),
  licensePlate: v.licensePlate,
  notes: v.notes,
});

export async function demoRoutes(app: FastifyInstance) {
  const notFound = (reply: FastifyReply) =>
    reply.status(404).send({ error: { code: "notFound" } });

  app.get("/demo/vehicles", async (req) => {
    const rows = await prisma.vehicle.findMany({
      where: { orgId: req.auth.orgId, deletedAt: null },
      orderBy: { createdAt: "asc" },
    });
    return { items: rows.map(vehicleRow) };
  });

  app.get("/demo/vehicles/:id", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vehicle = await prisma.vehicle.findFirst({
      where: { id, orgId: req.auth.orgId, deletedAt: null },
    });
    if (!vehicle) return notFound(reply);
    return vehicleRow(vehicle);
  });

  app.get("/demo/vehicles/:id/parts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vehicle = await prisma.vehicle.findFirst({
      where: { id, orgId: req.auth.orgId, deletedAt: null },
      select: { id: true, unit: true },
    });
    if (!vehicle) return notFound(reply);
    const parts = await prisma.part.findMany({
      where: { vehicleId: id, orgId: req.auth.orgId, deletedAt: null },
      orderBy: { name: "asc" },
    });
    return {
      vehicleId: vehicle.id,
      unit: vehicle.unit,
      items: parts.map((p) => ({
        id: p.id,
        name: p.name,
        category: p.category,
        status: p.status,
        criticality: p.criticality,
        cycleValue: num(p.cycleValue),
        usageAtLastService: num(p.usageAtLastService),
        timeCycleMonths: p.timeCycleMonths,
        lastServiceDate: day(p.lastServiceDate),
        notes: p.notes,
      })),
    };
  });

  app.get("/demo/vehicles/:id/alerts", async (req, reply) => {
    const { id } = req.params as { id: string };
    const result = await computeVehicleAlerts(prisma, req.auth.orgId, id);
    if (!result) return notFound(reply);
    return result;
  });

  app.get("/demo/vehicles/:id/log-entries", async (req, reply) => {
    const { id } = req.params as { id: string };
    const vehicle = await prisma.vehicle.findFirst({
      where: { id, orgId: req.auth.orgId, deletedAt: null },
      select: { id: true },
    });
    if (!vehicle) return notFound(reply);
    const logs = await prisma.logEntry.findMany({
      where: { vehicleId: id, orgId: req.auth.orgId, deletedAt: null },
      orderBy: { date: "desc" },
      take: 20,
    });
    return {
      vehicleId: vehicle.id,
      items: logs.map((l) => ({
        id: l.id,
        date: day(l.date),
        type: l.type,
        description: l.description,
        usageValue: num(l.usageValue),
        costCents: l.costCents !== null ? Number(l.costCents) : null,
        mechanic: l.mechanic,
      })),
    };
  });

  app.get("/demo/reminders", async (req) => {
    const rows = await prisma.reminder.findMany({
      where: { orgId: req.auth.orgId, active: true, completedAt: null },
      orderBy: [{ dueDate: { sort: "asc", nulls: "last" } }, { createdAt: "asc" }],
      take: 50,
      include: { vehicle: { select: { name: true, unit: true } } },
    });
    return {
      items: rows.map((r) => ({
        id: r.id,
        vehicleId: r.vehicleId,
        vehicleName: r.vehicle.name,
        description: r.description,
        kind: r.kind,
        dueDate: day(r.dueDate),
        recurrence: r.recurrence,
        dueUsageValue: num(r.dueUsageValue),
        recurEveryValue: num(r.recurEveryValue),
        unit: r.vehicle.unit,
      })),
    };
  });
}
