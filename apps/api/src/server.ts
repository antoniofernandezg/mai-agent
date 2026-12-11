// Must be the first import: it loads the repository-root .env into the
// environment that everything below reads.
import "./env.js";
import Fastify from "fastify";
import type { FastifyInstance } from "fastify";
import cors from "@fastify/cors";
import helmet from "@fastify/helmet";
import rateLimit from "@fastify/rate-limit";
import { healthRoutes } from "./routes/health.js";
import { maiRoutes } from "./routes/mai.js";
import { demoRoutes } from "./routes/demo.js";
import { prisma } from "./lib/prisma.js";
import { requireDemoIdentity } from "./lib/demo-auth.js";

const port = Number(process.env.PORT || 3001);
const host = process.env.HOST || "0.0.0.0";

async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: { level: process.env.LOG_LEVEL || "info" },
  });

  await app.register(cors, {
    origin: process.env.CORS_ORIGIN?.split(",") || false,
    credentials: true,
  });
  await app.register(helmet);
  // Process-wide limiter; the MAI router tightens it for the endpoints that
  // call a model provider.
  await app.register(rateLimit, {
    max: 100,
    timeWindow: "1 minute",
  });

  app.setErrorHandler((err, req, reply) => {
    const e = err as { code?: string; message: string };
    // Prisma error codes become stable dotted codes instead of 500s with
    // database details in the message.
    if (e.code === "P2002") {
      return reply.status(409).send({ error: { code: "db.conflict", detail: e.message } });
    }
    if (e.code === "P2025") {
      return reply.status(404).send({ error: { code: "db.notFound" } });
    }
    if (e.code?.startsWith("P")) {
      return reply.status(400).send({ error: { code: "db.error", detail: e.message } });
    }
    req.log.error({ err }, "unhandled error");
    return reply.status(500).send({ error: { code: "server.error" } });
  });

  // The demo identity on every request. This is NOT authentication: see
  // lib/demo-auth.ts and SECURITY.md.
  requireDemoIdentity(app);

  app.register(healthRoutes, { prefix: "/api/v1" });
  app.register(demoRoutes, { prefix: "/api/v1" });
  app.register(maiRoutes, { prefix: "/api/v1" });

  app.addHook("onClose", async () => {
    await prisma.$disconnect();
  });
  return app;
}

async function main() {
  const app = await buildApp();
  await app.listen({ port, host });

  // On SIGTERM/SIGINT close gracefully: a hijacked SSE stream can keep
  // app.close() pending, so the database disconnect is forced after a bound.
  const shutdown = async (signal: NodeJS.Signals) => {
    app.log.info({ signal }, "shutting down gracefully");
    const force = setTimeout(() => {
      app.log.error("graceful shutdown timed out — forcing exit");
      void prisma
        .$disconnect()
        .catch(() => {})
        .finally(() => process.exit(1));
    }, 8_000);
    force.unref();
    try {
      await app.close();
      process.exit(0);
    } catch (err) {
      app.log.error({ err }, "error during shutdown");
      process.exit(1);
    }
  };
  process.once("SIGTERM", () => void shutdown("SIGTERM"));
  process.once("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

