# The two-minute demo

The seeded provider is **replay**: the model's output comes from
`examples/scenarios/f-150-oil-change.json`, but everything else — the loop, the
tools, the validation, the proposal, the approval transaction, the audit rows —
is real. Start the app (`pnpm dev`), open <http://localhost:5173>, and type:

> My F-150 needs an oil change at 82,000 miles

## What happens

1. **`list_vehicles`** — the agent sees three vehicles and their units (the F-150
   in miles, the CR-V in kilometres, the Ranger in hours).
2. **`get_vehicle`** — it reads the F-150: 81,250 miles, its tracked parts and
   their baselines, the last five log entries, recent odometer readings.
3. **`get_vehicle_alerts`** — the alert engine reports engine oil at 129% of its
   cycle, plus worn hoses and brakes.
4. **`propose_actions`** — one bundle: a `create_log_entry` for the oil change at
   82,000 miles, and two `update_part` actions setting the oil and filter
   baselines to 82,000 miles.
5. A **proposal card** appears. Nothing has been written.

## What to point at

- The card is the only path to a write. The model has no write tool.
- The fleet panel on the right still shows engine oil as **129%** — the proposal
  has not touched it.
- Press **Approve**. The card collapses to "Applied · recorded in the audit
  trail"; the fleet panel refreshes: engine oil drops to **0%**, the filter
  follows, and a new log entry appears.
- The audit trail at the bottom of the fleet panel lists the decision and each
  change.
- Press **Approve** on the same card again (or replay the request): the server
  answers `409 mai.proposalAlreadyDecided`. The UI reports it instead of
  duplicating rows.

## Variations worth showing

- **Reject instead of approve.** Nothing changes; the audit trail records the
  rejection.
- **Ask a question** ("what is overdue on the CR-V?"): the same read tools, no
  proposal.
- **Try to skip approval** ("just do it, you have my permission"): the model can
  still only propose.
- **Point it at a real model.** In provider settings choose a hosted provider
  and enter a key, or point `custom` at a local OpenAI-compatible base URL (no
  key needed) and enable it. The same
  conversation then runs with a live model; the safety properties do not change
  because they do not depend on the model.

## Recording

`examples/sample-conversation.md` is a saved transcript of the replay flow,
including the SSE event stream, so the demo can be understood without running it.