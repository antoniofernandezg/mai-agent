# curl walkthrough

The full flow against a running API (`pnpm dev`), with no UI. Requires `jq`.

```bash
API=http://localhost:3001/api/v1
F150=33333333-3333-4333-8333-3333333333f1

# The seeded demo fleet
curl -s $API/demo/vehicles | jq '.items[] | {name, unit, currentUsage}'
curl -s $API/mai/status
```

```json
{"enabled":true,"provider":"replay","webSearch":false}
```

## 1. Start a conversation

```bash
CONV=$(curl -s -X POST $API/mai/conversations \
  -H 'content-type: application/json' -d '{}' | jq -r .id)
echo $CONV
```

## 2. Send a message and watch the stream

`-N` disables curl buffering, so the server-sent events appear as they happen.

```bash
curl -sN -X POST $API/mai/conversations/$CONV/messages \
  -H 'content-type: application/json' \
  -d '{"content":"My F-150 needs an oil change at 82,000 miles","locale":"en"}'
```

```
event: start
data: {"userMessageId":"…","title":"My F-150 needs an oil change at 82,000 miles"}

event: tool_start
data: {"name":"list_vehicles"}
event: tool_end
data: {"name":"list_vehicles"}

event: tool_start
data: {"name":"get_vehicle"}
event: tool_end
data: {"name":"get_vehicle"}

event: tool_start
data: {"name":"get_vehicle_alerts"}
event: tool_end
data: {"name":"get_vehicle_alerts"}

event: tool_start
data: {"name":"propose_actions"}
event: proposal
data: {"proposalId":"…","actions":[{"type":"create_log_entry","label":"Engine oil and oil filter change"},
  {"type":"update_part","label":"Engine Oil","entityId":"…","changes":[…]}, …]}
event: tool_end
data: {"name":"propose_actions"}

event: delta
data: {"text":"Your F-150 is at 81,250 miles and the engine oil is overdue …"}
event: done
data: {"messageId":"…","title":"My F-150 needs an oil change at 82,000 miles"}
```

## 3. Nothing has been written yet

```bash
curl -s $API/mai/conversations/$CONV/messages | jq '.pendingProposals[0].proposalId'
curl -s $API/demo/vehicles/$F150 | jq '.currentUsage'          # still 81250
curl -s $API/demo/vehicles/$F150/parts | jq '.items[] | select(.name=="Engine Oil")'
```

## 4. Approve

```bash
P=$(curl -s $API/mai/conversations/$CONV/messages | jq -r '.pendingProposals[0].proposalId')
curl -s -X POST $API/mai/proposals/$P/approve | jq
```

```json
{
  "proposalId": "…",
  "status": "approved",
  "results": [
    { "type": "create_log_entry", "entityId": "…", "summary": "Engine oil and oil filter change" },
    { "type": "update_part", "entityId": "…", "summary": "Engine Oil" },
    { "type": "update_part", "entityId": "…", "summary": "Oil Filter" }
  ]
}
```

## 5. The change is visible, and the alert cleared

```bash
curl -s $API/demo/vehicles/$F150 | jq '.currentUsage'                     # 82000
curl -s $API/demo/vehicles/$F150/parts \
  | jq '.items[] | select(.name=="Engine Oil") | {usageAtLastService, lastServiceDate}'
curl -s $API/demo/vehicles/$F150/alerts | jq '[.alerts[] | {level, category, usagePct}]'
curl -s $API/mai/audit | jq '[.items[] | {action, entityType}]'
```

## 6. A second decision is refused

```bash
curl -s -o /dev/null -w '%{http_code}\n' -X POST $API/mai/proposals/$P/approve   # 409
curl -s -X POST $API/mai/proposals/$P/approve
```

```json
{"error":{"code":"mai.proposalAlreadyDecided"}}
```

## Other things to try

```bash
# Reject instead of approve
curl -s -X POST $API/mai/proposals/$P/reject | jq

# The alert for the Ranger (tracked in hours) and the CR-V (kilometres)
curl -s $API/demo/vehicles/33333333-3333-4333-8333-3333333333a3/alerts | jq
curl -s $API/demo/vehicles/33333333-3333-4333-8333-3333333333c2/alerts | jq

# Validation: an invalid proposal is reported to the model, not stored
curl -s -X POST $API/mai/conversations -H 'content-type: application/json' -d '{}' \
  | jq -r .id

# Provider configuration (the key is never returned)
curl -s $API/mai/config | jq '{provider, enabled, hasApiKey, apiKeyMasked}'
```