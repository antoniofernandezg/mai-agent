import { describe, it, expect } from "vitest";
import { loadReplayScript, parseReplayScript, streamReplay } from "../lib/mai/replay.js";
import { MaiProviderError } from "../lib/mai/providers.js";
import type { MaiEndpoint } from "../lib/mai/types.js";

const baseEndpoint = (script: ReturnType<typeof parseReplayScript>): MaiEndpoint => ({
  kind: "replay",
  baseUrl: "",
  model: "scripted",
  script,
  cursor: 0,
});

async function collect(endpoint: MaiEndpoint) {
  const events = [];
  for await (const ev of streamReplay({
    endpoint,
    apiKey: "",
    messages: [],
  })) {
    events.push(ev);
  }
  return events;
}

describe("replay script parsing", () => {
  it("rejects invalid JSON and scripts without turns", () => {
    expect(() => parseReplayScript("not json")).toThrowError(MaiProviderError);
    expect(() => parseReplayScript('{"turns":[]}')).toThrowError(MaiProviderError);
    expect(() => parseReplayScript("{}")).toThrowError(MaiProviderError);
  });

  it("rejects a turn with neither toolCalls nor text, and a call without a name", () => {
    expect(() => parseReplayScript('{"turns":[{}]}')).toThrowError(/needs toolCalls or text/);
    expect(() => parseReplayScript('{"turns":[{"toolCalls":[{"arguments":{}}]}]}')).toThrowError(
      /name is required/,
    );
    expect(() => parseReplayScript('{"turns":[{"toolCalls":[{"name":"x","arguments":[]}]}]}')).toThrowError(
      /arguments must be an object/,
    );
  });

  it("loads the default scenario and it only uses declared tool names", () => {
    const script = loadReplayScript({});
    expect(script.turns.length).toBeGreaterThan(0);
    const declared = new Set([
      "list_vehicles",
      "get_vehicle",
      "get_vehicle_parts",
      "get_vehicle_alerts",
      "get_reminders",
      "propose_actions",
      "search_maintenance_specs",
    ]);
    for (const turn of script.turns) {
      for (const call of turn.toolCalls ?? []) {
        expect(declared, `scenario calls undeclared tool "${call.name}"`).toContain(call.name);
      }
    }
  });
});

describe("streamReplay", () => {
  it("emits the scripted tool calls in order, each with a unique id", async () => {
    const endpoint = baseEndpoint(
      parseReplayScript(
        JSON.stringify({
          turns: [
            { toolCalls: [{ name: "list_vehicles", arguments: {} }] },
            { toolCalls: [{ name: "get_vehicle", arguments: { vehicleId: "x" } }] },
            { text: "All done." },
          ],
        }),
      ),
    );

    const first = await collect(endpoint);
    const call = first.find((e) => e.type === "tool_call");
    expect(call).toMatchObject({ type: "tool_call", call: { name: "list_vehicles", arguments: "{}" } });
    expect(first.at(-1)).toMatchObject({ type: "finish", stopReason: "tool_use" });

    const second = await collect(endpoint);
    const secondCall = second.find((e) => e.type === "tool_call");
    expect(secondCall).toMatchObject({ call: { name: "get_vehicle" } });
    if (call?.type === "tool_call" && secondCall?.type === "tool_call") {
      expect(secondCall.call.id).not.toBe(call.call.id);
    }

    const third = await collect(endpoint);
    expect(third).toEqual([
      { type: "text_delta", text: "All done." },
      { type: "finish", stopReason: "end_turn" },
    ]);
  });

  it("ends the turn quietly once the script is exhausted", async () => {
    const endpoint = baseEndpoint(parseReplayScript('{"turns":[{"text":"one"}]}'));
    await collect(endpoint);
    const after = await collect(endpoint);
    expect(after).toEqual([{ type: "finish", stopReason: "end_turn" }]);
  });
});