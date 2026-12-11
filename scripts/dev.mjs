#!/usr/bin/env node
// `pnpm dev`: starts the API and the web dev server together.
// The API needs the root `.env`; the web dev server proxies /api to it.
import { spawn } from "node:child_process";
import { loadRootEnv } from "./load-root-env.mjs";

loadRootEnv();

const children = [
  spawn("pnpm", ["--filter", "@mai/api", "dev"], { stdio: "inherit" }),
  spawn("pnpm", ["--filter", "@mai/web", "dev"], { stdio: "inherit", cwd: undefined }),
];

let stopping = false;
const stopAll = (code) => {
  if (stopping) return;
  stopping = true;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
  }
  process.exitCode = code;
};

for (const child of children) {
  child.on("error", (err) => {
    console.error(err.message);
    stopAll(1);
  });
  // When one process exits the other must not keep running headless.
  child.on("exit", (code) => stopAll(code ?? 0));
}

process.on("SIGINT", () => stopAll(130));
process.on("SIGTERM", () => stopAll(143));
