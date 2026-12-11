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

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository
(**Security** tab, **Report a vulnerability**). Please do not open a public
issue for a security problem.

There is no bug bounty.
