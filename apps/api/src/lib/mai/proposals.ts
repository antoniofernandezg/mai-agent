import { DEFAULT_CYCLES } from "@mai/shared";
import { Prisma, type PrismaClient } from "@prisma/client";
import type { ValidatedAction } from "./tools.js";

// Types for the transaction client (interactive transactions pass a client
// with the same model API as `prisma`).
type Tx = Prisma.TransactionClient | PrismaClient;

export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

// --- Typed failures ----------------------------------------------------------

export class ProposalConflictError extends Error {
  constructor(public code: "mai.proposalAlreadyDecided" | "mai.proposalExpired") {
    super(code);
  }
}

export class ProposalStaleError extends Error {
  constructor(
    public code: "mai.proposalStale" | "vehicles.odometerRollback" | "vehicles.unitChange",
    public detail?: string,
  ) {
    super(code);
  }
}

/** A pending proposal older than the TTL is expired (derived — no cron). */
export function isExpired(createdAt: Date, now = new Date()): boolean {
  return now.getTime() - createdAt.getTime() > PROPOSAL_TTL_MS;
}

async function requireVehicle(tx: Tx, orgId: string, vehicleId: string) {
  const vehicle = await tx.vehicle.findFirst({
    where: { id: vehicleId, orgId, deletedAt: null },
  });
  if (!vehicle) throw new ProposalStaleError("mai.proposalStale", `vehicle ${vehicleId} not found`);
  return vehicle;
}

async function requirePart(tx: Tx, orgId: string, partId: string) {
  const part = await tx.part.findFirst({ where: { id: partId, orgId, deletedAt: null } });
  if (!part) throw new ProposalStaleError("mai.proposalStale", `part ${partId} not found`);
  return part;
}

/** DEFAULT_CYCLES for a category, converted to the vehicle's usage unit. */
export function defaultCyclesFor(
  category: keyof typeof DEFAULT_CYCLES,
  unit: "km" | "mi" | "hours",
): { cycleValue: number | null; timeCycleMonths: number | null } {
  const d = DEFAULT_CYCLES[category];
  const cycleValue =
    unit === "km" ? d.cycleKm : unit === "mi" ? d.cycleMi : unit === "hours" ? d.cycleHours : null;
  return { cycleValue: cycleValue ?? null, timeCycleMonths: d.timeCycleMonths ?? null };
}

// --- Executor ------------------------------------------------------------------
// Every write the agent can cause goes through here, inside the approval
// transaction, and writes one audit row.

export type ActionResult = {
  type: ValidatedAction["type"];
  entityId: string;
  summary: string;
};

type ExecContext = { proposalId: string | null; conversationId: string | null };

/**
 * Audit row for one executed action. Written inside the same transaction as
 * the change it describes, so an audit row exists if and only if the change
 * happened.
 */
async function audit(
  tx: Tx,
  orgId: string,
  userId: string | null,
  ctx: ExecContext,
  event: { action: string; entityType: string; entityId: string; changes?: Prisma.InputJsonValue },
): Promise<void> {
  await tx.maiAuditEvent.create({
    data: {
      orgId,
      userId,
      conversationId: ctx.conversationId,
      proposalId: ctx.proposalId,
      action: event.action,
      entityType: event.entityType,
      // Plain text on purpose: an entity id is not always a UUID.
      entityId: event.entityId,
      changes: event.changes,
    },
  });
}

async function executeAction(
  tx: Tx,
  orgId: string,
  userId: string | null,
  action: ValidatedAction,
  ctx: ExecContext,
): Promise<ActionResult> {
  switch (action.type) {
    case "create_vehicle": {
      const data = action.data;
      const vehicle = await tx.vehicle.create({
        data: { ...data, orgId, createdBy: userId, currentUsage: data.currentUsage ?? 0 },
      });
      await audit(tx, orgId, userId, ctx, {
        action: "vehicle.create",
        entityType: "vehicle",
        entityId: vehicle.id,
        changes: data as unknown as Prisma.InputJsonValue,
      });
      return { type: action.type, entityId: vehicle.id, summary: `${vehicle.name} created` };
    }

    case "update_vehicle": {
      const vehicle = await requireVehicle(tx, orgId, action.vehicleId);
      if (action.data.unit && action.data.unit !== vehicle.unit) {
        // A unit change would reinterpret every stored usage value on the
        // vehicle and its parts, so a proposal cannot do it silently.
        throw new ProposalStaleError("vehicles.unitChange", "unit changes are not allowed via proposals");
      }
      // Defense in depth: proposals stored before currentUsage was removed
      // from updateVehicleSchema bypass Zod on approve, so the executor itself
      // must never write the odometer outside the add_odometer_reading path.
      if ("currentUsage" in action.data) {
        throw new ProposalStaleError(
          "mai.proposalStale",
          "currentUsage changes must go through add_odometer_reading",
        );
      }
      await tx.vehicle.update({ where: { id: vehicle.id }, data: action.data as Prisma.VehicleUpdateInput });
      await audit(tx, orgId, userId, ctx, {
        action: "vehicle.update",
        entityType: "vehicle",
        entityId: vehicle.id,
        changes: action.data as Prisma.InputJsonValue,
      });
      return { type: action.type, entityId: vehicle.id, summary: vehicle.name };
    }

    case "add_odometer_reading": {
      const vehicle = await requireVehicle(tx, orgId, action.vehicleId);
      const value = action.data.value;
      // An odometer must never go backwards: a lower value means the model (or
      // the user) mixed up vehicles or units, so the whole proposal is stale.
      if (value < Number(vehicle.currentUsage)) {
        throw new ProposalStaleError("vehicles.odometerRollback");
      }
      const reading = await tx.odometerReading.create({
        data: {
          orgId,
          vehicleId: vehicle.id,
          value,
          readingDate: action.data.readingDate ? new Date(action.data.readingDate) : new Date(),
          source: "manual",
          createdBy: userId,
        },
      });
      await tx.vehicle.update({ where: { id: vehicle.id }, data: { currentUsage: value } });
      await audit(tx, orgId, userId, ctx, {
        action: "vehicle.odometer_reading",
        entityType: "vehicle",
        entityId: vehicle.id,
        changes: { odometer: value } as Prisma.InputJsonValue,
      });
      return {
        type: action.type,
        entityId: reading.id,
        summary: `${value} ${vehicle.unit}`,
      };
    }

    case "create_part": {
      const vehicle = await requireVehicle(tx, orgId, action.vehicleId);
      const data = action.data;
      // Fill cycles from DEFAULT_CYCLES when the model did not specify them,
      // converted to the vehicle's unit.
      const defaults =
        data.cycleValue === undefined || data.timeCycleMonths === undefined
          ? defaultCyclesFor(data.category, vehicle.unit as "km" | "mi" | "hours")
          : null;
      const part = await tx.part.create({
        data: {
          orgId,
          vehicleId: vehicle.id,
          name: data.name,
          category: data.category,
          status: data.status,
          partNumber: data.partNumber ?? null,
          criticality: data.criticality,
          lastServiceDate: data.lastServiceDate ? new Date(data.lastServiceDate) : null,
          cycleValue: data.cycleValue ?? defaults?.cycleValue ?? null,
          usageAtLastService: data.usageAtLastService ?? null,
          timeCycleMonths: data.timeCycleMonths ?? defaults?.timeCycleMonths ?? null,
          notes: data.notes,
          createdBy: userId,
        },
      });
      await audit(tx, orgId, userId, ctx, {
        action: "part.create",
        entityType: "part",
        entityId: part.id,
      });
      return { type: action.type, entityId: part.id, summary: part.name };
    }

    case "update_part": {
      const part = await requirePart(tx, orgId, action.partId);
      const d = action.data;
      const data: Prisma.PartUpdateInput = {};
      if (d.name !== undefined) data.name = d.name;
      if (d.category !== undefined) data.category = d.category;
      if (d.status !== undefined) data.status = d.status;
      if (d.partNumber !== undefined) data.partNumber = d.partNumber;
      if (d.criticality !== undefined) data.criticality = d.criticality;
      if (d.lastServiceDate !== undefined) {
        data.lastServiceDate = d.lastServiceDate ? new Date(d.lastServiceDate) : null;
      }
      if (d.cycleValue !== undefined) data.cycleValue = d.cycleValue;
      if (d.usageAtLastService !== undefined) data.usageAtLastService = d.usageAtLastService;
      if (d.timeCycleMonths !== undefined) data.timeCycleMonths = d.timeCycleMonths;
      if (d.notes !== undefined) data.notes = d.notes;
      await tx.part.update({ where: { id: part.id }, data });
      await audit(tx, orgId, userId, ctx, {
        action: "part.update",
        entityType: "part",
        entityId: part.id,
        changes: d as Prisma.InputJsonValue,
      });
      return { type: action.type, entityId: part.id, summary: part.name };
    }

    case "create_reminder": {
      const vehicle = await requireVehicle(tx, orgId, action.vehicleId);
      const d = action.data;
      const reminder = await tx.reminder.create({
        data: {
          orgId,
          vehicleId: vehicle.id,
          description: d.description,
          kind: d.kind,
          dueDate: d.dueDate ? new Date(d.dueDate) : null,
          recurrence: d.recurrence,
          dueUsageValue: d.dueUsageValue,
          recurEveryValue: d.recurEveryValue,
          createdBy: userId,
        },
      });
      await audit(tx, orgId, userId, ctx, {
        action: "reminder.create",
        entityType: "reminder",
        entityId: reminder.id,
      });
      return { type: action.type, entityId: reminder.id, summary: reminder.description };
    }

    case "create_log_entry": {
      const vehicle = await requireVehicle(tx, orgId, action.vehicleId);
      const d = action.data;
      // Ids from the model are never trusted (threat model T5): the part must
      // exist in this org AND belong to the vehicle the entry is written for.
      if (d.partId) {
        const part = await requirePart(tx, orgId, d.partId);
        if (part.vehicleId !== vehicle.id) {
          throw new ProposalStaleError("mai.proposalStale", "part does not belong to vehicle");
        }
      }
      // Backdated entries (usage below current) are legitimate historical
      // records, so there is no rollback check here (that rule belongs to
      // odometer readings). Only an entry ABOVE the current odometer records a
      // new reading.
      if (d.usageValue !== undefined && d.usageValue > Number(vehicle.currentUsage)) {
        await tx.odometerReading.create({
          data: {
            orgId,
            vehicleId: vehicle.id,
            value: d.usageValue,
            readingDate: new Date(d.date),
            source: "log_entry",
            createdBy: userId,
          },
        });
        await tx.vehicle.update({
          where: { id: vehicle.id },
          data: { currentUsage: d.usageValue },
        });
      }
      const log = await tx.logEntry.create({
        data: {
          orgId,
          vehicleId: vehicle.id,
          partId: d.partId,
          date: new Date(d.date),
          type: d.type,
          description: d.description,
          usageValue: d.usageValue,
          costCents: d.costCents ? BigInt(d.costCents) : BigInt(0),
          mechanic: d.mechanic,
          createdBy: userId,
        },
      });
      await audit(tx, orgId, userId, ctx, {
        action: "log.create",
        entityType: "logEntry",
        entityId: log.id,
      });
      return { type: action.type, entityId: log.id, summary: d.description.slice(0, 80) };
    }
  }
}

/** Execute every action of a proposal inside one transaction. */
export async function executeProposalActions(
  tx: Tx,
  orgId: string,
  userId: string | null,
  actions: ValidatedAction[],
  opts?: { proposalId?: string | null; conversationId?: string | null },
): Promise<ActionResult[]> {
  const ctx: ExecContext = {
    proposalId: opts?.proposalId ?? null,
    conversationId: opts?.conversationId ?? null,
  };
  const results: ActionResult[] = [];
  for (const action of actions) {
    results.push(await executeAction(tx, orgId, userId, action, ctx));
  }
  return results;
}

// --- Approve / reject ---------------------------------------------------------

function storedActions(proposal: { actions: Prisma.JsonValue }): ValidatedAction[] {
  return proposal.actions as unknown as ValidatedAction[];
}

/** Minimal structured-logger surface the routes pass in (Fastify's `req.log`). */
export type PostCommitLogger = {
  warn(obj: Record<string, unknown>, msg: string): void;
  error(obj: Record<string, unknown>, msg: string): void;
};

const POST_COMMIT_RETRY_DELAYS_MS = [200, 600];

/**
 * Bounded retry for a load-bearing post-commit write (the `proposal_result`
 * message): a single transient failure would permanently lose the decision
 * context for the next model turn. 3 attempts total, short backoff.
 */
const RETRYABLE_PRISMA_CODES = new Set(["P1001", "P1002", "P1008", "P1017", "P2024", "P2034"]);

/** Prisma errors carry a `code`; only connection/pool/conflict codes are transient. */
function isRetryable(err: unknown): boolean {
  const code = (err as { code?: unknown } | null)?.code;
  if (typeof code === "string" && code.startsWith("P")) return RETRYABLE_PRISMA_CODES.has(code);
  return true;
}

async function withBoundedRetry<T>(
  fn: () => Promise<T>,
  onRetry?: (err: unknown, nextAttempt: number) => void,
): Promise<T> {
  let lastErr: unknown;
  for (let attempt = 0; ; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      const delay = POST_COMMIT_RETRY_DELAYS_MS[attempt];
      // Deterministic failures (constraint/validation) fail fast; transient
      // ones log the intermediate attempt so the first error isn't lost.
      if (delay === undefined || !isRetryable(err)) break;
      onRetry?.(err, attempt + 2);
      await new Promise((resolve) => setTimeout(resolve, delay));
    }
  }
  throw lastErr;
}

/**
 * Best-effort post-commit logger: the decision is already committed, so these
 * failures are logged (with a stack) and never surfaced. The proposal_result
 * message is load-bearing for the next turn, hence the error level; the audit
 * entry stays at warn. Uses the request's structured logger when provided so
 * entries correlate with the request.
 */
function logPostCommitFailure(
  msg: string,
  meta: { proposalId: string; orgId: string },
  level: "warn" | "error" = "warn",
  log?: PostCommitLogger,
) {
  return (err: unknown) => {
    if (log) {
      log[level]({ err, ...meta }, msg);
      return;
    }
    const payload = JSON.stringify({
      msg,
      proposalId: meta.proposalId,
      orgId: meta.orgId,
      err: err instanceof Error ? (err.stack ?? err.message) : String(err),
    });
    if (level === "error") console.error(payload);
    else console.warn(payload);
  };
}

/**
 * Post-commit side effects shared by approve/reject: the decision's audit
 * entry and the conversation's `proposal_result` message. The decision is
 * already committed, so each write is best-effort per write; the
 * proposal_result message is load-bearing for the next turn, so it is retried
 * (bounded) and its final failures log at error level with a stack. Run in
 * parallel — neither promise can reject.
 */
async function writeDecisionSideEffects(
  prisma: PrismaClient,
  opts: {
    proposalId: string;
    orgId: string;
    userId: string;
    conversationId: string;
    action: "mai.proposal.approve" | "mai.proposal.reject";
    status: "approved" | "rejected";
    results?: ActionResult[];
    log?: PostCommitLogger;
  },
): Promise<void> {
  const resultPayload: Record<string, unknown> = { proposalId: opts.proposalId, status: opts.status };
  if (opts.results) resultPayload.results = opts.results;
  // Log meta is exactly these two fields: passing `opts` would serialize userId,
  // conversationId, the full results array and the request logger itself.
  const logMeta = { proposalId: opts.proposalId, orgId: opts.orgId };
  await Promise.all([
    prisma.maiAuditEvent
      .create({
        data: {
          orgId: opts.orgId,
          userId: opts.userId,
          conversationId: opts.conversationId,
          proposalId: opts.proposalId,
          action: opts.action,
          entityType: "maiProposal",
          entityId: opts.proposalId,
        },
      })
      .catch(logPostCommitFailure(`${opts.action}: audit write failed`, logMeta, "warn", opts.log)),
    withBoundedRetry(async () => {
      // Idempotency guard: a lost response after a committed insert must not
      // produce a second proposal_result (the next turn reads EVERY standalone
      // tool message as a decision note). The payload always contains the id.
      const existing = await prisma.maiMessage.findFirst({
        where: {
          conversationId: opts.conversationId,
          toolName: "proposal_result",
          content: { contains: opts.proposalId },
        },
      });
      if (existing) return existing;
      return prisma.maiMessage.create({
        data: {
          conversationId: opts.conversationId,
          role: "tool",
          toolName: "proposal_result",
          content: JSON.stringify(resultPayload),
        },
      });
    },
      (err, nextAttempt) =>
        opts.log?.warn({ err, ...logMeta, nextAttempt }, "proposal_result insert failed — retrying"),
    ).catch(logPostCommitFailure(`${opts.action}: proposal_result write failed`, logMeta, "error", opts.log)),
  ]);
}

/**
 * Idempotent approve: atomic pending→approved, full re-validation and
 * execution in ONE transaction (any failure rolls the status back to
 * pending, so the user can reject or an administrator can intervene).
 */
export async function approveProposal(opts: {
  prisma: PrismaClient;
  proposalId: string;
  orgId: string;
  userId: string;
  log?: PostCommitLogger;
}): Promise<{
  status: "approved";
  results: ActionResult[];
  conversationId: string;
}> {
  const { prisma, proposalId, orgId, userId, log } = opts;

  const proposal = await prisma.maiProposal.findFirst({ where: { id: proposalId, orgId } });
  if (!proposal) throw new ProposalStaleError("mai.proposalStale", "proposal not found");
  if (proposal.status === "approved" || proposal.status === "rejected") {
    throw new ProposalConflictError("mai.proposalAlreadyDecided");
  }
  if (proposal.status === "expired" || isExpired(proposal.createdAt)) {
    await prisma.maiProposal.updateMany({
      where: { id: proposalId, orgId, status: "pending" },
      data: { status: "expired" },
    });
    throw new ProposalConflictError("mai.proposalExpired");
  }

  let results: ActionResult[] = [];
  await prisma.$transaction(async (tx) => {
    // The compare-and-set on `status: "pending"` is the idempotency gate: two
    // concurrent approvals of the same proposal cannot both win.
    const upd = await tx.maiProposal.updateMany({
      where: { id: proposalId, orgId, status: "pending" },
      data: { status: "approved", decidedBy: userId, decidedAt: new Date() },
    });
    if (upd.count === 0) throw new ProposalConflictError("mai.proposalAlreadyDecided");

    results = await executeProposalActions(tx, orgId, userId, storedActions(proposal), {
      proposalId,
      conversationId: proposal.conversationId,
    });

    await tx.maiProposal.update({ where: { id: proposalId }, data: { results } });
  });

  // Best-effort per write: the proposal is already approved and executed, so a
  // post-commit failure must not fail the decide response.
  await writeDecisionSideEffects(prisma, {
    proposalId,
    orgId,
    userId,
    conversationId: proposal.conversationId,
    action: "mai.proposal.approve",
    status: "approved",
    results,
    log,
  });

  return {
    status: "approved",
    results,
    conversationId: proposal.conversationId,
  };
}

export async function rejectProposal(opts: {
  prisma: PrismaClient;
  proposalId: string;
  orgId: string;
  userId: string;
  log?: PostCommitLogger;
}): Promise<{ status: "rejected" }> {
  const { prisma, proposalId, orgId, userId, log } = opts;

  const proposal = await prisma.maiProposal.findFirst({ where: { id: proposalId, orgId } });
  if (!proposal) throw new ProposalStaleError("mai.proposalStale", "proposal not found");
  if (proposal.status === "approved" || proposal.status === "rejected") {
    throw new ProposalConflictError("mai.proposalAlreadyDecided");
  }

  const upd = await prisma.maiProposal.updateMany({
    where: { id: proposalId, orgId, status: "pending" },
    data: { status: "rejected", decidedBy: userId, decidedAt: new Date() },
  });
  if (upd.count === 0) throw new ProposalConflictError("mai.proposalAlreadyDecided");

  // Best-effort per write, like approve: the decision is already persisted, so
  // a failed audit or proposal_result write is logged, not surfaced.
  await writeDecisionSideEffects(prisma, {
    proposalId,
    orgId,
    userId,
    conversationId: proposal.conversationId,
    action: "mai.proposal.reject",
    status: "rejected",
    log,
  });

  return { status: "rejected" };
}
