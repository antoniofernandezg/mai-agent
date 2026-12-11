#!/usr/bin/env node
// Runs a command with the repository-root `.env` loaded, for example:
//   node scripts/with-env.mjs pnpm --filter @mai/api exec prisma migrate deploy
import { spawn } from "node:child_process";
import { loadRootEnv } from "./load-root-env.mjs";

loadRootEnv();

const [command, ...args] = process.argv.slice(2);
if (!command) {
  console.error("usage: node scripts/with-env.mjs <command> [args...]");
  process.exit(2);
}

const child = spawn(command, args, { stdio: "inherit", env: process.env });
child.on("error", (err) => {
  console.error(err.message);
  process.exit(1);
});
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
