import type { FastifyInstance, FastifyRequest } from "fastify";

/**
 * Demo identity. The source product authenticates users and scopes every
 * query by their organization; this reference implementation keeps the scoping
 * code exactly as it was and replaces only the identity source, so nothing in
 * this file is an authentication mechanism.
 *
 * The ids are real UUIDs because every `org_id` / `user_id` column is a Postgres
 * `uuid` (a friendly string such as "demo-org" would be rejected on write).
 */
export const DEMO_ORG_ID = "11111111-1111-4111-8111-111111111111";
export const DEMO_USER_ID = "22222222-2222-4222-8222-222222222222";

export type DemoAuth = { userId: string; orgId: string };

declare module "fastify" {
  interface FastifyRequest {
    auth: DemoAuth;
  }
}

/** Registers the hook that puts the demo identity on every request. */
export function requireDemoIdentity(app: FastifyInstance) {
  app.addHook("onRequest", async (req: FastifyRequest) => {
    req.auth = { userId: DEMO_USER_ID, orgId: DEMO_ORG_ID };
  });
}
