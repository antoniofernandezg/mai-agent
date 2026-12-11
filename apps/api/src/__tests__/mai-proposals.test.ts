import { describe, it, expect, vi } from "vitest";
import {
  validateAction,
  validateProposedActions,
  type ValidatedAction,
} from "../lib/mai/tools.js";
import {
  isExpired,
  executeProposalActions,
  approveProposal,
  rejectProposal,
  defaultCyclesFor,
  ProposalConflictError,
  ProposalStaleError,
  PROPOSAL_TTL_MS,
} from "../lib/mai/proposals.js";

const VEHICLE_ID = "11111111-1111-1111-1111-111111111111";
const PART_ID = "22222222-2222-2222-2222-222222222222";

function fakeTx(overrides: Record<string, unknown> = {}) {
  const created: unknown[] = [];
  const vehicle = {
    findFirst: vi.fn(async () => ({
      id: VEHICLE_ID,
      orgId: "org1",
      name: "Truck",
      unit: "km",
      currentUsage: 100_000,
      deletedAt: null,
    })),
    update: vi.fn(async () => ({})),
    create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({ id: "new-vehicle", ...data })),
  };
  const base = {
    vehicle,
    part: {
      findFirst: vi.fn(async () => ({ id: PART_ID, orgId: "org1", name: "Battery", deletedAt: null })),
      create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return { id: "new-part", ...data };
      }),
      update: vi.fn(async () => ({})),
    },
    odometerReading: { create: vi.fn(async () => ({})) },
    logEntry: { create: vi.fn(async () => ({ id: "new-log" })) },
    reminder: { create: vi.fn(async () => ({ id: "new-reminder", description: "x" })) },
    maiAuditEvent: { create: vi.fn(async () => ({})) },
    ...overrides,
  };
  return { tx: base as any, created };
}

describe("validateAction", () => {
  it("accepts create_part and fills category via the classifier when omitted", () => {
    const r = validateAction({
      type: "create_part",
      data: { vehicleId: VEHICLE_ID, name: "Radiator coolant hose" },
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.action.type === "create_part") {
      expect(r.action.vehicleId).toBe(VEHICLE_ID);
      expect(r.action.data.category).toBeTruthy();
    }
  });

  it("rejects create_part without vehicleId", () => {
    const r = validateAction({ type: "create_part", data: { name: "Battery" } });
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.join(" ")).toMatch(/vehicleId/);
  });

  it("accepts create_reminder (date kind) with dueDate", () => {
    const r = validateAction({
      type: "create_reminder",
      data: {
        vehicleId: VEHICLE_ID,
        description: "Oil change",
        kind: "date",
        dueDate: "2026-10-01",
      },
    });
    expect(r.ok).toBe(true);
  });

  it("rejects create_reminder date kind without dueDate (schema refinement)", () => {
    const r = validateAction({
      type: "create_reminder",
      data: { vehicleId: VEHICLE_ID, description: "Oil change", kind: "date" },
    });
    expect(r.ok).toBe(false);
  });

  it("requires partId (uuid) for update_part", () => {
    const bad = validateAction({ type: "update_part", data: { status: "replaced" } });
    expect(bad.ok).toBe(false);
    const good = validateAction({
      type: "update_part",
      data: { partId: PART_ID, status: "replaced" },
    });
    expect(good.ok).toBe(true);
  });

  it("requires a uuid vehicleId for add_odometer_reading", () => {
    const bad = validateAction({ type: "add_odometer_reading", data: { vehicleId: "abc", value: 10 } });
    expect(bad.ok).toBe(false);
    const good = validateAction({
      type: "add_odometer_reading",
      data: { vehicleId: VEHICLE_ID, value: 101_000 },
    });
    expect(good.ok).toBe(true);
  });

  it("rejects negative cost on create_log_entry", () => {
    const r = validateAction({
      type: "create_log_entry",
      data: {
        vehicleId: VEHICLE_ID,
        date: "2026-09-01",
        description: "Replaced battery",
        costCents: -5,
      },
    });
    expect(r.ok).toBe(false);
  });

  it("accepts a create_vehicle proposal with profile fields only", () => {
    const r = validateAction({
      type: "create_vehicle",
      data: { name: "Ranger", type: "offroad", unit: "hours", currentUsage: 120 },
    });
    expect(r.ok).toBe(true);
    if (r.ok && r.action.type === "create_vehicle") {
      expect(r.action.data.unit).toBe("hours");
    }
  });

  it("validateProposedActions collects errors per action with index prefix", () => {
    const r = validateProposedActions([
      { type: "create_vehicle", data: { name: "Ranger" } },
      { type: "update_part", data: { status: "replaced" } },
    ]);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors[0]).toMatch(/^actions\[1\]/);
  });
});

describe("defaultCyclesFor", () => {
  it("picks the km cycle for km vehicles", () => {
    expect(defaultCyclesFor("hoses", "km")).toEqual({ cycleValue: 80_000, timeCycleMonths: 48 });
  });

  it("picks the mi cycle for mi vehicles", () => {
    expect(defaultCyclesFor("brakes", "mi")).toEqual({ cycleValue: 25_000, timeCycleMonths: 24 });
  });

  it("picks hours and nulls out distance cycles", () => {
    expect(defaultCyclesFor("filters", "hours")).toEqual({ cycleValue: null, timeCycleMonths: 12 });
  });
});

describe("isExpired (24h TTL, derived)", () => {
  it("is false for a fresh proposal", () => {
    expect(isExpired(new Date())).toBe(false);
  });

  it("is true past the TTL", () => {
    expect(isExpired(new Date(Date.now() - PROPOSAL_TTL_MS - 1))).toBe(true);
  });
});

describe("executeProposalActions (fake tx)", () => {
  type CreatePartAction = Extract<ValidatedAction, { type: "create_part" }>;
  const createPartAction: CreatePartAction = {
    type: "create_part",
    vehicleId: VEHICLE_ID,
    data: {
      vehicleId: VEHICLE_ID,
      name: "Serpentine belt",
      category: "belts",
      status: "ok",
      criticality: "high",
    },
  };

  it("fills missing cycles from DEFAULT_CYCLES converted to the vehicle unit", async () => {
    const { tx, created } = fakeTx();
    const results = await executeProposalActions(tx, "org1", "user1", [createPartAction]);
    expect(results).toHaveLength(1);
    expect(results[0]!.type).toBe("create_part");
    expect(created[0]).toMatchObject({
      name: "Serpentine belt",
      category: "belts",
      cycleValue: 60_000, // belts km cycle
      timeCycleMonths: 48,
      vehicleId: VEHICLE_ID,
    });
  });

  it("keeps explicit cycles and writes an audit entry", async () => {
    const action: CreatePartAction = {
      ...createPartAction,
      data: { ...createPartAction.data, cycleValue: 42_000, timeCycleMonths: 30 },
    };
    const { tx, created } = fakeTx();
    await executeProposalActions(tx, "org1", "user1", [action]);
    expect(created[0]).toMatchObject({ cycleValue: 42_000, timeCycleMonths: 30 });
    expect(tx.maiAuditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "part.create", entityId: "new-part" }) }),
    );
  });

  it("throws stale when the vehicle is gone and leaves the tx to roll back", async () => {
    const { tx } = fakeTx({
      vehicle: { findFirst: vi.fn(async () => null) },
    });
    await expect(executeProposalActions(tx, "org1", "user1", [createPartAction])).rejects.toThrowError(
      ProposalStaleError,
    );
  });

  it("rejects odometer rollback (value below current usage)", async () => {
    const { tx } = fakeTx();
    const action: ValidatedAction = {
      type: "add_odometer_reading",
      vehicleId: VEHICLE_ID,
      data: { value: 99_000 }, // currentUsage is 100_000
    };
    await expect(executeProposalActions(tx, "org1", "user1", [action])).rejects.toMatchObject({
      code: "vehicles.odometerRollback",
    });
  });

  it("executes an odometer reading and bumps currentUsage", async () => {
    const { tx } = fakeTx();
    const action: ValidatedAction = {
      type: "add_odometer_reading",
      vehicleId: VEHICLE_ID,
      data: { value: 105_000 },
    };
    const results = await executeProposalActions(tx, "org1", "user1", [action]);
    expect(results[0]!.summary).toContain("105000");
    expect(tx.vehicle.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { currentUsage: 105_000 } }),
    );
  });

  it("allows backdated log entries (usage below current) without touching the odometer", async () => {
    // Regression: a log entry for a past service (e.g. battery replaced at 78,777 km
    // while the vehicle now reads 100,000) must NOT be rejected as an odometer rollback.
    const { tx } = fakeTx();
    const r = validateAction({
      type: "create_log_entry",
      data: {
        vehicleId: VEHICLE_ID,
        date: "2025-06-30",
        description: "Replaced both batteries",
        usageValue: 78_777,
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const results = await executeProposalActions(tx, "org1", "user1", [r.action]);
    expect(results[0]!.type).toBe("create_log_entry");
    expect(tx.logEntry.create).toHaveBeenCalledTimes(1);
    expect(tx.odometerReading.create).not.toHaveBeenCalled();
    expect(tx.vehicle.update).not.toHaveBeenCalled();
  });

  it("bumps the odometer when a log entry exceeds current usage", async () => {
    const { tx } = fakeTx();
    const r = validateAction({
      type: "create_log_entry",
      data: {
        vehicleId: VEHICLE_ID,
        date: "2026-09-02",
        description: "Oil change",
        usageValue: 120_000,
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    await executeProposalActions(tx, "org1", "user1", [r.action]);
    expect(tx.odometerReading.create).toHaveBeenCalledTimes(1);
    expect(tx.vehicle.update).toHaveBeenCalledWith(
      expect.objectContaining({ data: { currentUsage: 120_000 } }),
    );
  });

  it("writes exactly one audit row for every action type", async () => {
    const { tx } = fakeTx();
    const actions: ValidatedAction[] = [
      { type: "create_vehicle", data: { name: "Trailer", type: "travel_trailer", unit: "km", fuel: "other", currentUsage: 0 } },
      { type: "update_vehicle", vehicleId: VEHICLE_ID, data: { notes: "Serviced" } },
      { type: "add_odometer_reading", vehicleId: VEHICLE_ID, data: { value: 101_000 } },
      createPartAction,
      { type: "update_part", partId: PART_ID, data: { status: "review_soon" } },
      {
        type: "create_reminder",
        vehicleId: VEHICLE_ID,
        data: { vehicleId: VEHICLE_ID, description: "Inspect brakes", kind: "date", dueDate: "2027-01-01", recurrence: "once" },
      },
      {
        type: "create_log_entry",
        vehicleId: VEHICLE_ID,
        data: { vehicleId: VEHICLE_ID, date: "2026-12-10", description: "Inspection", type: "preventive", costCents: 0 },
      },
    ];
    const results = await executeProposalActions(tx, "org1", "user1", actions);
    expect(results).toHaveLength(actions.length);
    expect(tx.maiAuditEvent.create).toHaveBeenCalledTimes(actions.length);
  });
});

describe("approveProposal / rejectProposal (fake prisma)", () => {
  const ORG = "org1";
  const USER = "user1";
  const PROPOSAL_ID = "33333333-3333-4333-8333-333333333301";
  const CONVERSATION_ID = "33333333-3333-4333-8333-333333333302";

  const partAction: ValidatedAction = {
    type: "create_part",
    vehicleId: VEHICLE_ID,
    data: { vehicleId: VEHICLE_ID, name: "Serpentine belt", category: "belts", status: "ok", criticality: "high" },
  };

  /** A prisma stand-in: the transaction passes a fake tx straight through. */
  function fakePrisma(proposal: Record<string, unknown> | null, winRace = true) {
    const findFirst = vi.fn(async () => proposal);
    const updateMany = vi.fn(async ({ data }: { data: Record<string, unknown> }) => ({
      count: winRace ? 1 : 0,
      ...data,
    }));
    const update = vi.fn(async () => ({}));
    // Inside the transaction the executor uses the fleet models AND the
    // proposal model (the status flip and the stored results).
    const tx = {
      ...fakeTx().tx,
      maiProposal: { updateMany, update },
    };
    return {
      tx,
      findFirst,
      updateMany,
      prisma: {
        maiProposal: { findFirst, updateMany, update },
        maiMessage: { findFirst: vi.fn(async () => null), create: vi.fn(async () => ({})) },
        maiAuditEvent: { create: vi.fn(async () => ({})) },
        $transaction: vi.fn(async (fn: (t: unknown) => Promise<unknown>) => fn(tx)),
      } as any,
    };
  }

  const pending = () => ({
    id: PROPOSAL_ID,
    conversationId: CONVERSATION_ID,
    status: "pending",
    createdAt: new Date(),
    actions: [partAction],
  });

  it("approves once: executes the actions and records the decision", async () => {
    const { prisma, tx } = fakePrisma(pending(), true);
    const out = await approveProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER });
    expect(out.status).toBe("approved");
    expect(out.results).toHaveLength(1);
    // Pending -> approved happens inside the transaction, with the decider recorded.
    expect(prisma.maiProposal.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { id: PROPOSAL_ID, orgId: ORG, status: "pending" },
        data: expect.objectContaining({ status: "approved", decidedBy: USER }),
      }),
    );
    // One audit row for the executed action (written inside the transaction,
    // on the tx client), one for the decision (written after commit).
    const actionAudits = tx.maiAuditEvent.create.mock.calls.map(
      (c: unknown[]) => (c[0] as { data: { action: string } }).data.action,
    );
    const decisionAudits = prisma.maiAuditEvent.create.mock.calls.map(
      (c: unknown[]) => (c[0] as { data: { action: string } }).data.action,
    );
    expect(actionAudits).toEqual(["part.create"]);
    expect(decisionAudits).toEqual(["mai.proposal.approve"]);
  });

  it("refuses a second decision with the conflict code", async () => {
    const { prisma } = fakePrisma({ ...pending(), status: "approved" });
    await expect(approveProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER })).rejects.toMatchObject({
      code: "mai.proposalAlreadyDecided",
    });
    expect(prisma.maiProposal.updateMany).not.toHaveBeenCalled();
  });

  it("loses cleanly when a concurrent approval wins the status race", async () => {
    const { prisma } = fakePrisma(pending(), false);
    await expect(approveProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER })).rejects.toBeInstanceOf(
      ProposalConflictError,
    );
  });

  it("refuses a proposal that is unknown in this organization", async () => {
    const { prisma } = fakePrisma(null);
    await expect(approveProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER })).rejects.toMatchObject({
      code: "mai.proposalStale",
    });
  });

  it("expires a proposal older than the TTL without executing it", async () => {
    const { prisma } = fakePrisma({ ...pending(), createdAt: new Date(Date.now() - PROPOSAL_TTL_MS - 1) });
    await expect(approveProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER })).rejects.toMatchObject({
      code: "mai.proposalExpired",
    });
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it("reject records the decision without executing anything", async () => {
    const { prisma } = fakePrisma(pending());
    const out = await rejectProposal({ prisma, proposalId: PROPOSAL_ID, orgId: ORG, userId: USER });
    expect(out.status).toBe("rejected");
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(prisma.maiAuditEvent.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ action: "mai.proposal.reject" }) }),
    );
  });
});

describe("create_log_entry part ownership (threat model T5)", () => {
  const OTHER_VEHICLE_ID = "44444444-4444-4444-4444-444444444444";
  const OTHER_PART_ID = "55555555-5555-5555-5555-555555555555";

  /** A parts table the fake lookup actually filters, like the org-scoped query. */
  function txWithParts(parts: Array<{ id: string; orgId: string; vehicleId: string }>) {
    return fakeTx({
      part: {
        findFirst: vi.fn(
          async ({ where }: { where: { id: string; orgId: string; deletedAt: null } }) =>
            parts.find((p) => p.id === where.id && p.orgId === where.orgId) ?? null,
        ),
        create: vi.fn(),
        update: vi.fn(),
      },
    });
  }

  function logActionWithPart(partId: string): ValidatedAction {
    const r = validateAction({
      type: "create_log_entry",
      data: {
        vehicleId: VEHICLE_ID,
        date: "2026-12-10",
        description: "Oil change",
        // Above the current odometer (100,000): a missing ownership check would
        // also write a reading and bump the vehicle before the log row.
        usageValue: 120_000,
        partId,
      },
    });
    if (!r.ok) throw new Error(`fixture should validate: ${r.errors.join("; ")}`);
    return r.action;
  }

  it("rejects a part that belongs to another vehicle in the same org", async () => {
    const { tx } = txWithParts([{ id: OTHER_PART_ID, orgId: "org1", vehicleId: OTHER_VEHICLE_ID }]);
    await expect(
      executeProposalActions(tx, "org1", "user1", [logActionWithPart(OTHER_PART_ID)]),
    ).rejects.toMatchObject({ code: "mai.proposalStale" });
    // Nothing at all was written: no log row, no reading, no odometer bump.
    expect(tx.logEntry.create).not.toHaveBeenCalled();
    expect(tx.odometerReading.create).not.toHaveBeenCalled();
    expect(tx.vehicle.update).not.toHaveBeenCalled();
    expect(tx.maiAuditEvent.create).not.toHaveBeenCalled();
  });

  it("rejects a part id from another organization", async () => {
    const { tx } = txWithParts([{ id: OTHER_PART_ID, orgId: "org2", vehicleId: VEHICLE_ID }]);
    await expect(
      executeProposalActions(tx, "org1", "user1", [logActionWithPart(OTHER_PART_ID)]),
    ).rejects.toMatchObject({ code: "mai.proposalStale" });
    expect(tx.logEntry.create).not.toHaveBeenCalled();
    expect(tx.odometerReading.create).not.toHaveBeenCalled();
    expect(tx.vehicle.update).not.toHaveBeenCalled();
  });

  it("accepts a part that belongs to the target vehicle", async () => {
    const { tx } = txWithParts([{ id: PART_ID, orgId: "org1", vehicleId: VEHICLE_ID }]);
    const results = await executeProposalActions(tx, "org1", "user1", [logActionWithPart(PART_ID)]);
    expect(results[0]!.type).toBe("create_log_entry");
    expect(tx.logEntry.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ partId: PART_ID, vehicleId: VEHICLE_ID }),
      }),
    );
  });
});

describe("update_vehicle cannot move the odometer", () => {
  it("rejects currentUsage in an update_vehicle proposal and names the right tool", () => {
    const r = validateAction({
      type: "update_vehicle",
      data: { vehicleId: VEHICLE_ID, currentUsage: 1 },
    });
    expect(r.ok).toBe(false);
    if (!r.ok) {
      expect(r.errors.join(" ")).toMatch(/currentUsage/);
      expect(r.errors.join(" ")).toMatch(/add_odometer_reading/);
    }
  });

  it("still accepts profile-only updates", () => {
    const r = validateAction({
      type: "update_vehicle",
      data: { vehicleId: VEHICLE_ID, notes: "Serviced", color: "#ff0000" },
    });
    expect(r.ok).toBe(true);
  });

  it("executor refuses a stored payload that still carries currentUsage", async () => {
    // Proposals persisted before the schema fix bypass Zod on approve; the
    // executor must still never write the odometer outside the reading path.
    const { tx } = fakeTx();
    const legacy = {
      type: "update_vehicle",
      vehicleId: VEHICLE_ID,
      data: { currentUsage: 1 },
    } as unknown as ValidatedAction;
    await expect(executeProposalActions(tx, "org1", "user1", [legacy])).rejects.toMatchObject({
      code: "mai.proposalStale",
    });
    expect(tx.vehicle.update).not.toHaveBeenCalled();
    expect(tx.maiAuditEvent.create).not.toHaveBeenCalled();
  });
});

describe("flexible date coercion in validateAction", () => {
  it("converts written dates to ISO for create_log_entry (17-jun-2026 regression)", async () => {
    const { parseFlexibleDate } = await import("@mai/shared");
    expect(parseFlexibleDate("17-jun-2026")).toBe("2026-06-17");
    const r = validateAction({
      type: "create_log_entry",
      data: {
        vehicleId: VEHICLE_ID,
        date: "17-jun-2026",
        description: "Cambio de aceite",
        usageValue: 145_871,
      },
    });
    expect(r.ok).toBe(true);
    if (!r.ok || r.action.type !== "create_log_entry") return;
    expect(r.action.data.date).toBe("2026-06-17");
  });

  it("converts readingDate and dueDate too", () => {
    const odo = validateAction({
      type: "add_odometer_reading",
      data: { vehicleId: VEHICLE_ID, value: 100, readingDate: "3-ene-2027" },
    });
    expect(odo.ok).toBe(true);
    if (odo.ok && odo.action.type === "add_odometer_reading") {
      expect(odo.action.data.readingDate).toBe("2027-01-03");
    }

    const rem = validateAction({
      type: "create_reminder",
      data: {
        vehicleId: VEHICLE_ID,
        description: "Rotación de llantas",
        kind: "date",
        dueDate: "15-dic-2026",
      },
    });
    expect(rem.ok).toBe(true);
    if (rem.ok && rem.action.type === "create_reminder") {
      expect(rem.action.data.dueDate).toBe("2026-12-15");
    }
  });

  it("rejects unparseable dates with an actionable hint", () => {
    const r = validateAction({
      type: "create_log_entry",
      data: { vehicleId: VEHICLE_ID, date: "ayer por la tarde", description: "x" },
    });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    const dateIssue = r.errors.find((e) => e.startsWith("date:"));
    expect(dateIssue).toContain("ISO-8601 YYYY-MM-DD");
    expect(dateIssue).toContain("17-jun-2026");
  });
});
