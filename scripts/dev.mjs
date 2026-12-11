#!/usr/bin/env node
// `pnpm dev`: starts the API and the web dev server together.
// The API gets the root `.env`; the web dev server proxies /api to it on the
// same port, so `PORT=3101 pnpm dev` keeps the two in step.
import { spawn } from "node:child_process";
import { loadRootEnv } from "./load-root-env.mjs";

loadRootEnv();

const apiPort = process.env.PORT || "3001";
const env = {
  ...process.env,
  // An explicit value wins; otherwise follow whatever port the API got.
  VITE_API_PROXY_TARGET: process.env.VITE_API_PROXY_TARGET || `http://127.0.0.1:${apiPort}`,
};

const children = [
  spawn("pnpm", ["--filter", "@mai/api", "dev"], { stdio: "inherit", env }),
  spawn("pnpm", ["--filter", "@mai/web", "dev"], { stdio: "inherit", env }),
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