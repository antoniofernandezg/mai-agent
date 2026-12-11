# MAI — a production-shaped LLM agent, extracted from a real product

MAI is a reference implementation of an LLM agent that reads a fleet of
vehicles with tools, searches for external specifications, and **proposes
changes that a human must approve**. It is extracted from a real
fleet-maintenance product and sanitized for public study.

```mermaid
flowchart LR
  B[browser<br/>chat + approval cards] -->|SSE| W[web app]
  W -->|/api/v1| A[API]
  A --> L[agent loop<br/>max 8 tool calls]
  L --> T[tools<br/>read · propose]
  T --> D[(PostgreSQL<br/>fleet · agent)]
  L --> P[provider adapter]
  P --> M[model provider<br/>or replay script]
  T -.-> S[web search<br/>optional]
  A --> C[proposal executor<br/>one transaction]
  C --> D
```

## What it demonstrates

- **A server-side agent loop with tool calling.** Bounded (8 model calls per
  turn), with a context budget, disconnect abort and a per-conversation lock.
- **Approval-gated writes.** The model has no write tool. It can only call
  `propose_actions`; the actions are validated, stored, shown as a card, and
  executed only after a decision, in one transaction.
- **Multi-provider adapters.** OpenAI-compatible (OpenAI, DeepSeek, Alibaba, any
  local server) and Anthropic, behind one interface, plus a **replay provider**
  that runs the whole pipeline from a script with no model at all.
- **SSE streaming.** Token deltas, tool activity, proposal cards and heartbeats
  over a POST response.
- **Security controls.** BYOK keys encrypted at rest (AES-256-GCM), an SSRF
  guard re-validated on every turn, redirects refused, and an audit trail
  written in the same transaction as the change it describes.
- **Tests without a database or a model.** 302 unit tests on in-memory fakes
  and scripted model output.

## Quickstart

Needs Node 22, pnpm 11 and Docker.

```bash
cp .env.example .env
docker compose up -d postgres   # Postgres 16 on :5432
pnpm install
pnpm migrate                    # applies prisma/migrations
pnpm seed                       # 3 vehicles, 15 parts, 5 reminders, 10 logs
pnpm dev                        # API :3001, web :5173
```

Open <http://localhost:5173>. The seeded configuration uses the **replay
provider**, so the demo works with no API key and no network:

> *My F-150 needs an oil change at 82,000 miles*

The agent lists vehicles, reads the F-150, checks its alerts, then proposes one
log entry and two part baselines. **Nothing is written until you press Approve.**
The fleet panel on the right refreshes when you do, and the audit trail at the
bottom records the decision and each change.

If port 5432 or 3001 is taken, set `POSTGRES_PORT` (and the matching
`DATABASE_URL`) or `PORT` in `.env`. `pnpm dev` points the web proxy at the API's
port automatically.

### Use a real model instead

In **Provider settings**, pick a hosted provider and give it a key, or point
`custom` at any OpenAI-compatible server (for example a local Ollama at
`http://localhost:11434/v1`) — a local server needs **no key**. Provider-native
web search is built into OpenAI, Anthropic and Alibaba; for other providers set
`TAVILY_API_KEY`, `BRAVE_API_KEY`, `SERPAPI_API_KEY`, or
`MAI_SEARCH_PROVIDER=duckduckgo` (keyless, rate-limited scrape) to let the agent
search too.

## How a turn works

1. `POST /mai/conversations/:id/messages` persists the user message and opens an
   SSE stream.
2. The loop builds the context (system prompt + last 50 messages, 96,000
   characters) and calls the provider adapter.
3. Tool calls come back: read tools run against org-scoped queries;
   `propose_actions` is validated with the **same Zod schemas the REST routes
   would use** and persisted as a *pending* proposal.
4. Invalid proposals return field-level errors to the model, which can correct
   itself — nothing is stored.
5. `POST /mai/proposals/:id/approve` flips `pending → approved` with a
   compare-and-set, re-checks the rows the actions touch, executes them, and
   writes one audit row per action — all in one transaction. A second approval
   gets `409 mai.proposalAlreadyDecided`; a proposal older than 24 hours is
   refused as expired.

More detail in [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md); the security model
is in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Layout

```
apps/api        Fastify API: agent loop, tools, proposals, demo endpoints
apps/web        Vite + React chat UI and fleet panel
packages/shared pure domain logic: Zod schemas, alerts, classifier, units
examples        curl walkthrough, replay scenario, recorded transcript
docs            architecture, threat model, evaluation, extraction map
```

The `examples/scenarios/*.json` files are replay scripts: ordered lists of the
tool calls a model would make. They drive the demo, the loop tests and the
evaluation harness.

## Tests and checks

```bash
pnpm test        # 302 unit tests, no database, no network
pnpm typecheck
pnpm lint
pnpm build       # production build: shared, API, web
```

CI runs lint, typecheck, test, the production build and `prisma validate` on
every push and pull request, plus a gitleaks scan of the full history. There
are no integration or browser tests; that is a deliberate scope cut (see
[docs/EVALUATION.md](docs/EVALUATION.md)).

## API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/v1/healthz`, `/readyz` | Liveness, database check |
| GET | `/api/v1/mai/status` | Whether the agent is usable |
| GET/PUT | `/api/v1/mai/config` | Provider configuration (key masked) |
| POST | `/api/v1/mai/config/test` | Ping the configured provider |
| GET/POST | `/api/v1/mai/conversations` | List, create |
| GET | `/api/v1/mai/conversations/:id/messages` | History + pending proposals |
| POST | `/api/v1/mai/conversations/:id/messages` | Send a turn (SSE) |
| POST | `/api/v1/mai/proposals/:id/approve`, `/reject` | Decide |
| GET | `/api/v1/mai/audit` | What the agent changed |
| GET | `/api/v1/demo/vehicles`, `.../parts`, `.../alerts`, `.../log-entries`, `/demo/reminders` | Read-only demo fleet |

Errors are `{ "error": { "code": "dotted.code" } }`; the UI maps codes to text.

## Limitations

- **No authentication.** Every request carries a fixed demo identity
  (`org_id`/`user_id` UUIDs). The org-scoped queries are real; the identity is
  not. See [SECURITY.md](SECURITY.md).
- **Single instance.** The conversation lock and the per-user chat rate limit
  live in process memory.
- **No attachments.** Reading invoices with a vision model is the most obvious
  next step and is deliberately left out of this cut.
- Web search depends on a provider or a key being configured; without either,
  the agent says its figures are rules of thumb instead of the OEM schedule.
- No billing, no multi-tenant user management, no email.

## License

MIT. See [LICENSE](LICENSE).