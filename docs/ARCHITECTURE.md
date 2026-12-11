# Architecture

## 1. System context

```
browser ──HTTP──> web app (Vite/React) ──/api/v1──> API (Fastify)
                                                      │
                        ┌─────────────────────────────┼──────────────────────────┐
                        │                             │                          │
                 agent loop  ──> provider adapter ──> model provider      tools (read)
                        │                                                  │
                        └── proposals ──> executor ──> PostgreSQL <──────────┘
                                                          ▲
                                  optional web search ────┘
```

The API is the only component that talks to a model provider. The browser never
sees a provider key.

## 2. Components

| Component | Where | Responsibility |
|---|---|---|
| Chat UI | `apps/web` | Streaming bubbles, tool badges, approval cards, fleet panel |
| Routes | `apps/api/src/routes` | HTTP/SSE surface, identity, rate limits, error mapping |
| Agent loop | `lib/mai/loop.ts` | Model calls, tool dispatch, persistence, iteration bound |
| Context builder | `lib/mai/agent.ts` | History window, budget, aborted-turn repair, run lock |
| Tools | `lib/mai/tools.ts` | Declarations, org-scoped executors, action validation |
| Proposals | `lib/mai/proposals.ts` | Approval transaction, re-checks, audit, decision notes |
| Adapters | `lib/mai/{openai-compat,anthropic,replay}.ts` | One event stream per provider |
| Domain | `packages/shared` | Zod schemas, alert engine, classifier, units, dates |

## 3. Request lifecycle

```mermaid
sequenceDiagram
  participant U as User
  participant W as Web
  participant A as API
  participant L as Loop
  participant P as Provider
  participant D as Database

  U->>W: "oil change at 82,000 miles"
  W->>A: POST /mai/conversations/:id/messages
  A->>D: persist user message
  A->>L: buildTurnContext + runAgentConversation
  L->>P: messages + tool definitions
  P-->>L: tool_call list_vehicles
  L->>D: execute read tool
  L->>W: SSE tool_start / tool_end
  L->>P: tool results
  P-->>L: tool_call propose_actions
  L->>L: validate actions (Zod)
  L->>D: persist proposal (pending)
  L->>W: SSE proposal (approval card)
  P-->>L: final text
  L-->>W: SSE delta, done
  U->>W: Approve
  W->>A: POST /mai/proposals/:id/approve
  A->>D: BEGIN · CAS pending→approved · re-check · execute · audit · COMMIT
  A->>D: proposal_result message + decision audit (post-commit)
  W->>A: refetch fleet, audit, messages
```

## 4. The agent loop

```
history = context(conversation)            # system + last 50 messages, ≤96,000 chars
repeat at most 8 times:                    # MAX_TOOL_ITERATIONS
  events = adapter.stream(history, tools)
  text   = concat(delta events)
  calls  = tool_call events
  if calls is empty: persist assistant text; stop
  persist assistant message with calls
  for each call:
    result = dispatch(call)                # read tool | search | propose_actions
    persist tool message; append to history
  # loop again so the model can read the results
```

Guards in the loop and around it:

- **Iteration cap (8).** A model that keeps calling tools is stopped; the turn
  ends with whatever text it produced.
- **Context budget.** Oldest messages are dropped first, but a tool-call group is
  never split (an assistant message with `toolCalls` must stay next to its tool
  results or providers reject the request).
- **Aborted-turn repair.** A disconnect can persist an assistant message whose
  tool results never landed. The context builder keeps only tool calls that have
  a stored result, so the next turn is not rejected with a dangling `tool_call_id`.
- **One run per conversation.** A second POST while a turn is running returns
  `409 mai.conversationBusy`. The lock is in process memory.
- **Disconnect abort.** Closing the connection aborts the model call and persists
  any partial text.
- **Rate limits.** 20 chat turns per minute per user (in memory), 20 requests per
  minute on the agent router, 100 requests per minute process-wide.

## 5. Tool design

Six tools are declared, seven when web search is available:

| Tool | Kind | Notes |
|---|---|---|
| `list_vehicles`, `get_vehicle`, `get_vehicle_parts`, `get_vehicle_alerts`, `get_reminders` | read | Org-scoped, `Decimal`/`BigInt` mapped to numbers before serialising |
| `propose_actions` | write **request** | Validated, stored, never executed by the model |
| `search_maintenance_specs` | read | Only when a provider or key enables search |

Why a fixed tool surface: tool descriptions are part of the prompt, so a tool set
built at request time from user input would be an instruction channel. Every
model gets the same tools; nothing the model reads can add one.

Why `propose_actions` instead of write tools: the model cannot express "write
now". The only path to a row is a human decision, and the decision executes a
stored, validated payload rather than regenerating it.

**Validation** happens once, when the proposal is created, against the same Zod
schemas a REST route would use (`propose_actions` nests each payload under
`data`, so ids travel with it). Invalid actions are returned to the model as
field errors with a shape hint; nothing is stored.

## 6. Proposal lifecycle

```
              propose_actions (valid)
                      │
                      ▼
                   pending ──reject──> rejected
                      │
        approve ──────┴──── (24 h) ──> expired
           │
           ▼
        approved
```

- **Idempotency.** Approval is a compare-and-set: `updateMany` where
  `status = "pending"`. The loser of a race gets
  `409 mai.proposalAlreadyDecided`.
- **Re-checks inside the transaction.** The stored actions are re-executed
  against fresh rows: a soft-deleted vehicle or part makes the proposal stale
  (`409 mai.proposalStale`); an odometer reading below the current value is
  refused (`409 vehicles.odometerRollback`); a unit change is refused.
- **Expiry is derived.** Nothing schedules it: a pending proposal older than
  24 hours is marked expired the first time it is read for a decision.
- **Decision context survives.** After commit, a `proposal_result` message is
  written to the conversation (bounded retry), so the next turn knows what the
  user decided. It is written once per proposal, guarded by a lookup, so a lost
  response cannot duplicate it.

## 7. Provider adapters

| Provider | Adapter | Auth header | Native search |
|---|---|---|---|
| `openai` | OpenAI-compatible | `Authorization: Bearer` | yes (Responses API) |
| `alibaba` | OpenAI-compatible | `Authorization: Bearer` | yes (`enable_search`) |
| `deepseek` | OpenAI-compatible | `Authorization: Bearer` | no |
| `custom` | OpenAI-compatible | `Authorization: Bearer` | no |
| `anthropic` | Anthropic Messages | `x-api-key` + version | yes (server tool) |
| `replay` | none | — | no |

All adapters yield the same events (`text_delta`, `tool_call`, `finish`).
Differences that matter are normalised in the adapter: tool-call ids, argument
JSON, `tool_result` blocks (Anthropic) versus `role: "tool"` messages
(OpenAI-compatible), and the `max_tokens` cap (Anthropic 8192, with a one-time
retry at 4096 for older models whose limit rejects it).

**The replay provider** is not a provider: it reads a scenario file (an ordered
list of `{ toolCalls, text }` turns) and emits those calls as events. The loop,
the tools, the validation and the proposals are the real ones. Its position
lives on the endpoint object created once per user turn, so a scenario is simply
"the calls the model would have made, in order".

## 8. Context budget

| Bound | Value | Rationale |
|---|---|---|
| Messages kept | 50 | Enough for a working session, small enough for 32k models |
| Characters | 96,000 | ~24k tokens at ~4 chars/token, leaving room for output |
| Tool-call arguments | counted | A `propose_actions` call can carry a large payload |

Search results are compacted (summaries and sources only) before they are stored
as tool results. Other tool results are not compacted: they are small by design.

## 9. Data model

```
Vehicle ─┬─ Part ── (LogEntry.partId, optional)
         ├─ LogEntry
         ├─ OdometerReading
         ├─ Reminder (self-relation for the next occurrence)
         └─ MaiConversation ─┬─ MaiMessage
                             └─ MaiProposal

MaiConfig (one row per org)   MaiAuditEvent
```

- `org_id` is on every row and every query filters by it. There is one
  organization in the demo; the scoping code is the production code.
- `MaiMessage` stores an assistant turn's `toolCalls` as JSON and each tool result
  as its own `tool` row. There is no `tool_call_id` column; the context builder
  zips results with the preceding assistant group.
- `MaiAuditEvent.entityId` is **text**, not a UUID: entity ids are not always
  UUIDs.
- Money is `BigInt` cents; usage is `Decimal`. Routes and tools convert before
  serialising, because neither type survives `JSON.stringify`.

## 10. Failure modes

| Failure | Behaviour |
|---|---|
| Provider unreachable / bad key | SSE `error` with a dotted code; the partial text is kept |
| Model returns invalid action JSON | Tool result lists field errors; the model retries; nothing stored |
| Model keeps calling tools | Loop stops at 8 iterations and persists a closing assistant message |
| Client disconnects | Model call aborted, partial text persisted |
| Proposal expired / already decided | `409` with a distinct code; the card explains it |
| Rows changed since the proposal | `409 mai.proposalStale`; ask again |
| Search provider fails | Tool result carries `search_failed`; the answer continues |
| Audit write fails post-commit | Logged, never surfaced (the change already happened) |

## 11. Design decisions and trade-offs

- **Approval gating vs. automatic execution.** Every write needs a click, which
  caps the agent's autonomy (a five-step cleanup becomes five approvals — they
  can be bundled into one card) but removes the class of bug where a model
  corrupts data. This is the central bet of the design.
- **Fixed tool surface vs. dynamic tools.** Less flexible, but a fixed surface
  cannot be extended by injected text.
- **Hand-written loop vs. an agent framework.** The whole loop is 100 lines and
  every behaviour (budget, abort, persistence) is visible; a framework would hide
  exactly the parts this repository is meant to show.
- **Per-turn SSRF re-validation.** One DNS lookup per turn instead of per model
  call: fewer lookups, a small window remains (see the threat model).
- **In-process coordination.** No Redis, no advisory locks. Correct on one
  instance; a second instance would need a shared lock and a shared rate limit.
- **Computed, stored-nowhere alerts.** Alerts are derived from parts and
  reminders on read, which is why approving a baseline makes an alert disappear.
- **`Decimal`/`BigInt` mapped at the edges.** The database keeps exact values;
  only the JSON boundary converts.