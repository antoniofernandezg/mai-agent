# Security

## Reference implementation, not production

MAI is a reference implementation extracted from a real product and sanitized
for public study. It demonstrates how an LLM agent can be built with
approval-gated writes and guarded provider access. It is **not** a production
service:

- Authentication is replaced by a fixed demo identity. Anyone who can reach the
  API can read and change the demo fleet.
- There is a single organization and no user accounts.
- The conversation lock and the chat rate limit live in process memory, so they
  only cover one API instance.

Do not deploy it as-is with real data or real API keys.

The security controls that the code does implement, and the residual risks, are
described in [docs/THREAT_MODEL.md](docs/THREAT_MODEL.md).

## Accepted dependency risks (`pnpm audit --prod`)

Recorded 2026-12-11. Revisit when a fix lands or the exposure changes.

- **zod < 4.6.6 — high, [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
  (CVE-2023-54404).** Memory exhaustion when a very large array is validated by
  an array schema *without a length constraint*. Explicitly accepted until the
  zod v4 migration: the only array schema in this repository is
  `propose_actions`' `actions`, capped at 10 items; request bodies are bounded
  by Fastify's default 1 MiB limit and the model-facing endpoints are
  rate-limited, so the advisory's attack shape is not reachable here. The v4
  migration is mechanical but touches every schema; it is scheduled after
  publication rather than rushed before it.
- **deepmerge-ts < 8.0.0 and effect <= 3.22.0 — high, Prisma CLI chain.** Both
  arrive through `@prisma/client → prisma → @prisma/config`, i.e. the
  generate/migrate tooling, not the runtime query path. No compatible Prisma
  6.x release carries the fixes yet (6.19.3 is the latest 6.x); bump Prisma
  when one lands.
- **i18next — moderate, [GHSA-6jcc-5g8w-32mx](https://github.com/advisories/GHSA-6jcc-5g8w-32mx).**
  Fixed by the bump to 26.7.2 (2026-12-11); no acceptance needed.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository
(**Security** tab, **Report a vulnerability**). Please do not open a public
issue for a security problem.

There is no bug bounty.
