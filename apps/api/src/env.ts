// Loads the repository-root `.env` (when present) into `process.env`.
// A variable that is already set in the real environment wins over `.env`, so
// a deployment can supply its own values. Must be imported before anything
// reads `process.env`: server.ts imports it first.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

export function loadRootEnv(): void {
  // apps/api/src/env.ts -> ../../../.env is the repository root.
  let text: string;
  try {
    text = readFileSync(fileURLToPath(new URL("../../../.env", import.meta.url)), "utf8");
  } catch {
    return; // no .env: the real environment is enough
  }
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

loadRootEnv();
