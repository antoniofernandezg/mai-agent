import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { MaiAdapterParams, MaiStreamEvent, ReplayScript } from "./types.js";
import { MaiProviderError } from "./providers.js";

/**
 * The replay adapter: a deterministic stand-in for a model provider.
 *
 * It replays a scripted conversation (a JSON "scenario") through the SAME
 * pipeline a real model uses: the agent loop asks it for a turn, it emits tool
 * calls, the loop runs the real tools against the real database, validates
 * proposals with the real schemas and persists real rows. Nothing is mocked
 * except the model's own output, which makes it useful for three things:
 *
 *  - a demo that runs with no model, no network and no API key;
 *  - deterministic tests of the loop, the proposal flow and approval;
 *  - a fixed baseline for the evaluation harness (see docs/EVALUATION.md).
 *
 * The script position lives on the resolved endpoint object: it is created
 * once per user turn and reused for every model call the loop makes in that
 * turn, so a scenario is simply "the calls the model would make, in order".
 */

/** Tool-call ids must be unique across a conversation's history. */
let callSeq = 0;

export function parseReplayScript(raw: string): ReplayScript {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new MaiProviderError("mai.replayScriptInvalid", "scenario is not valid JSON");
  }
  const turns = (parsed as { turns?: unknown }).turns;
  if (!Array.isArray(turns) || turns.length === 0) {
    throw new MaiProviderError("mai.replayScriptInvalid", "scenario needs a non-empty turns array");
  }
  const script: ReplayScript = {
    name: typeof (parsed as { name?: unknown }).name === "string" ? (parsed as { name: string }).name : undefined,
    turns: turns.map((turn, index) => {
      if (!turn || typeof turn !== "object") {
        throw new MaiProviderError("mai.replayScriptInvalid", `turn ${index} is not an object`);
      }
      const out: { toolCalls?: { name: string; arguments: Record<string, unknown> }[]; text?: string } = {};
      const toolCalls = (turn as { toolCalls?: unknown }).toolCalls;
      if (toolCalls !== undefined) {
        if (!Array.isArray(toolCalls)) {
          throw new MaiProviderError("mai.replayScriptInvalid", `turn ${index}: toolCalls must be an array`);
        }
        out.toolCalls = toolCalls.map((call, callIndex) => {
          const name = (call as { name?: unknown })?.name;
          const args = (call as { arguments?: unknown })?.arguments;
          if (typeof name !== "string" || !name) {
            throw new MaiProviderError("mai.replayScriptInvalid", `turn ${index}, call ${callIndex}: name is required`);
          }
          if (args !== undefined && (args === null || typeof args !== "object" || Array.isArray(args))) {
            throw new MaiProviderError(
              "mai.replayScriptInvalid",
              `turn ${index}, call ${callIndex}: arguments must be an object`,
            );
          }
          return { name, arguments: (args ?? {}) as Record<string, unknown> };
        });
        if (out.toolCalls.length === 0) out.toolCalls = undefined;
      }
      const text = (turn as { text?: unknown }).text;
      if (text !== undefined) {
        if (typeof text !== "string") {
          throw new MaiProviderError("mai.replayScriptInvalid", `turn ${index}: text must be a string`);
        }
        out.text = text;
      }
      if (!out.toolCalls && out.text === undefined) {
        throw new MaiProviderError("mai.replayScriptInvalid", `turn ${index} needs toolCalls or text`);
      }
      return out;
    }),
  };
  return script;
}

/** Default scenario, relative to the repository root. */
const DEFAULT_SCENARIO = "examples/scenarios/f-150-oil-change.json";

/**
 * Repository-root candidates, in order: the working directory (how the API is
 * normally started) and the location of this source file.
 */
function repoRoots(): string[] {
  const cwd = process.cwd();
  const roots = [cwd];
  if (cwd.endsWith("/apps/api")) roots.push(cwd.slice(0, -"/apps/api".length));
  // apps/api/src/lib/mai -> repository root (also true for the compiled layout).
  roots.push(fileURLToPath(new URL("../../../../../", import.meta.url)));
  return [...new Set(roots)];
}

/**
 * Load a scenario file. `MAI_REPLAY_SCRIPT` may be an absolute path or a path
 * relative to the repository root; unset means the default F-150 scenario.
 */
export function loadReplayScript(env = process.env): ReplayScript {
  const configured = (env.MAI_REPLAY_SCRIPT ?? "").trim();
  const relative = configured || DEFAULT_SCENARIO;
  const candidates = configured.startsWith("/")
    ? [configured]
    : repoRoots().map((root) => path.join(root, relative));
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) {
    throw new MaiProviderError(
      "mai.replayScriptInvalid",
      `scenario file not found: ${relative} (set MAI_REPLAY_SCRIPT to override)`,
    );
  }
  return parseReplayScript(readFileSync(found, "utf8"));
}

/** Emit the next scripted model call as the same event stream a real adapter yields. */
export async function* streamReplay(params: MaiAdapterParams): AsyncGenerator<MaiStreamEvent> {
  const script = params.endpoint.script;
  if (!script) {
    // Not a scenario: say so plainly instead of pretending to be a model.
    yield { type: "text_delta", text: "Replay provider selected but no scenario is loaded." };
    yield { type: "finish", stopReason: "end_turn" };
    return;
  }
  const cursor = params.endpoint.cursor ?? 0;
  const turn = script.turns[cursor];
  params.endpoint.cursor = cursor + 1;

  if (!turn) {
    // The script is exhausted: end the turn with no further tool calls.
    yield { type: "finish", stopReason: "end_turn" };
    return;
  }
  if (turn.text) {
    yield { type: "text_delta", text: turn.text };
  }
  for (const call of turn.toolCalls ?? []) {
    callSeq += 1;
    yield {
      type: "tool_call",
      call: { id: `replay-${callSeq}`, name: call.name, arguments: JSON.stringify(call.arguments) },
    };
  }
  yield { type: "finish", stopReason: turn.toolCalls?.length ? "tool_use" : "end_turn" };
}
