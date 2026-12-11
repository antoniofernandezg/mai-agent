# Extraction map

This repository is an extract of the agent from a private fleet-maintenance
product, sanitized for public study. This file records what came from where, so
a reader can see which parts are production code and which were written for the
extract.

## Copied, unchanged (apart from the package rename and the scrubs below)

| File | Role |
|---|---|
| `apps/api/src/lib/mai/ssrf.ts` | URL, DNS and private-range validation |
| `apps/api/src/lib/mai/crypto.ts` | AES-256-GCM key storage |
| `apps/api/src/lib/mai/search.ts` | Provider-native search (OpenAI, Anthropic, Alibaba) |
| `apps/api/src/lib/mai/websearch.ts` | App-side search (Tavily, Brave, SerpAPI, DuckDuckGo) |
| `apps/api/src/lib/mai/openai-compat.ts`, `anthropic.ts` | Adapters |
| `apps/api/src/lib/mai/types.ts` | Shared adapter types |
| `packages/shared/src/{alerts,classify,unit-format,date-parse}.ts` | Alert engine, classifier, unit and date helpers |

## Adapted

| File | What changed |
|---|---|
| `apps/api/src/lib/mai/agent.ts` | Removed tier-based memory expansion, page context and attachment metadata; added replay dispatch |
| `apps/api/src/lib/mai/loop.ts` | Removed the attachment tool branch |
| `apps/api/src/lib/mai/tools.ts` | Removed the attachment tool, template seeding text and the organization lookup (alert thresholds became a constant) |
| `apps/api/src/lib/mai/proposals.ts` | `create_vehicle` is a plain create (no catalog, template or onboarding seeding); attachment linkage removed; audit rows written to the new table; an audit row for every action type |
| `apps/api/src/lib/mai/prompt.ts` | Rewritten in part: product name, onboarding questionnaire, page context and attachments removed |
| `apps/api/src/routes/mai.ts` | Auth and role middleware replaced by the demo identity; tier gates and attachments removed; audit endpoint added |
| `packages/shared/src/{enums,schemas}.ts` | Trimmed to the demo domain; added the `replay` provider; removed the onboarding-history fields |
| Web components | `MaiChatPanel`, `ProposalCard` adapted: no attachments, no role gate, no page context, no continuation poll; a provider form built from the settings card |

## Written for this repository

| File | Why |
|---|---|
| `apps/api/src/lib/mai/replay.ts` | Deterministic provider (does not exist in the source product) |
| `apps/api/src/lib/demo-auth.ts` | Fixed demo identity; replaces authentication |
| `apps/api/src/lib/alert-settings.ts` | The three alert thresholds that were per-organization settings |
| `apps/api/src/lib/vehicle-alerts.ts` | Alert computation shared by the tool and the demo API |
| `apps/api/src/{env.ts,server.ts}`, `apps/api/src/routes/demo.ts` | A server entry and demo endpoints scoped to this extract |
| `apps/api/prisma/{schema.prisma,migrations/0001_init,seed.ts}` | Trimmed schema, one init migration, synthetic fleet |
| `apps/web/**` (layout, fleet panel, provider form, theme) | UI for the extract |
| `examples/`, `docs/`, `scripts/` | Walkthrough, scenario, documentation, env loader |

## Removed (and why)

| Removed | Why |
|---|---|
| Authentication, users, organizations, roles, invitations, refresh tokens | Replaced by the demo identity; the org-scoped queries remain |
| Billing, plans, tier gates | Not part of the agent story; the `expandedMemory` tier flag went with it |
| Catalog, parts import, service sync, savings, advice, onboarding | Product features around the agent |
| Attachments: upload, vision extraction, PDF rasterization | Deliberately out of this cut (see the README's limitations) |
| Alert state, notes, observed parts, alert detail screen | The alert *detail* product; the alert engine itself is kept |
| Admin console, CSV exports, dashboard, analytics | Product surface with no bearing on the agent |

## Scrubs

- Package scope changed from the source product's scope to `@mai/*`.
- Product name removed from the prompt and from a user agent string.
- A private LAN address used as a test fixture replaced with a generic private
  range.
- Design-document references in comments replaced with plain descriptions.
- Test fixtures that named the source product's own demo vehicle renamed.
- Seed data written from scratch (no rows from the private database).

## A note on accuracy

Where this documentation and the code disagree, the code is right. Several
capabilities of the source product — attachments, the alert-detail screen,
onboarding seeding — were removed rather than described, so that nothing here
claims behaviour that cannot be read in the repository.