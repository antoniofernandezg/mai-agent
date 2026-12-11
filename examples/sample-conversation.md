# Recorded conversation (replay provider)

Captured against a freshly seeded database. The model output is the script in
`examples/scenarios/f-150-oil-change.json`; the tool results are real.

**User:** My F-150 needs an oil change at 82,000 miles

**Tool:** `list_vehicles`

```json
{
  "vehicles": [
    { "id": "3333…f1", "name": "F-150", "make": "Ford", "model": "F-150 XLT", "year": 2018,
      "type": "pickup_truck", "odometer": 81250, "unit": "mi" },
    { "id": "3333…c2", "name": "CR-V", "make": "Honda", "model": "CR-V EX", "year": 2016,
      "type": "suv", "odometer": 96540, "unit": "km" },
    { "id": "3333…a3", "name": "Ranger", "make": "Polaris", "model": "Ranger XP 1000", "year": 2021,
      "type": "offroad", "odometer": 412.5, "unit": "hours" }
  ]
}
```

**Tool:** `get_vehicle` (F-150) — trimmed

```json
{
  "vehicle": { "name": "F-150", "year": 2018, "type": "pickup_truck", "unit": "mi", "odometer": 81250 },
  "parts": [
    { "name": "Engine Oil", "category": "engine", "cycle": 5000, "odometerAtLastService": 74800,
      "lastServiceDate": "2025-08-14" },
    { "name": "Oil Filter", "category": "filters", "cycle": 5000, "odometerAtLastService": 74800 },
    { "name": "Radiator Hoses", "category": "hoses", "cycle": 60000, "odometerAtLastService": 12000 },
    { "name": "Brake Pads (front)", "category": "brakes", "cycle": 35000, "odometerAtLastService": 50000 }
  ],
  "recentLogs": [
    { "date": "2026-10-02", "type": "preventive", "description": "Tire rotation and brake inspection" },
    { "date": "2025-08-14", "type": "preventive", "description": "Oil and filter change" }
  ]
}
```

**Tool:** `get_vehicle_alerts`

```json
{
  "alerts": [
    { "level": "urgent", "source": "category", "category": "engine", "worstPartName": "Engine Oil", "usagePct": 1.29 },
    { "level": "urgent", "source": "category", "category": "hoses", "worstPartName": "Radiator Hoses", "usagePct": 1.166 },
    { "level": "warning", "source": "category", "category": "brakes", "worstPartName": "Brake Pads (front)", "usagePct": 0.914 }
  ]
}
```

**Tool:** `propose_actions`

```json
{
  "actions": [
    { "type": "create_log_entry",
      "data": { "vehicleId": "3333…f1", "date": "2026-12-10", "type": "preventive",
                "description": "Engine oil and oil filter change", "usageValue": 82000,
                "costCents": 8900, "partId": "4444…01" } },
    { "type": "update_part",
      "data": { "partId": "4444…01", "usageAtLastService": 82000,
                "lastServiceDate": "2026-12-10", "status": "ok" } },
    { "type": "update_part",
      "data": { "partId": "4444…02", "usageAtLastService": 82000,
                "lastServiceDate": "2026-12-10", "status": "ok" } }
  ]
}
```

Tool result: `{ "ok": true, "proposalId": "…", "detail": "Proposal created and shown to the user as an approval card. Do not repeat it; wait for the user's decision." }`

**Assistant:** Your F-150 is at 81,250 miles and the engine oil is overdue (about
129% of its 5,000-mile cycle). I've proposed an oil and filter change at 82,000
miles, plus updated baselines for the oil and the oil filter. Nothing is written
until you approve it.

---

**User:** (presses Approve)

`POST /mai/proposals/:id/approve`

```json
{
  "status": "approved",
  "results": [
    { "type": "create_log_entry", "summary": "Engine oil and oil filter change" },
    { "type": "update_part", "summary": "Engine Oil" },
    { "type": "update_part", "summary": "Oil Filter" }
  ]
}
```

After the approval:

| Before | After |
|---|---|
| odometer 81,250 mi | 82,000 mi (the log entry was above the current value) |
| Engine Oil baseline 74,800 mi, **129%** | baseline 82,000 mi, **0%** |
| engine alert: urgent | engine alert: info |
| 4 log entries | 5 log entries |
| audit: empty | `mai.proposal.approve`, `log.create`, `part.update` ×2 |

A second approval returns `409 {"error":{"code":"mai.proposalAlreadyDecided"}}`.