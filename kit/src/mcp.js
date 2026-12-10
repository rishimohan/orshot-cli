// The product's hosted MCP server as a live catalog of operations: tools/list
// for what exists today, tools/call to run one. Nothing is copied into the
// CLI, so a tool added on the server is in `tools` at once.

import { CliError, EXIT } from "./errors.js";
import { request } from "./http.js";

/**
 * @param {{ url: string, token: () => Promise<string>, headers?: Record<string, string>, fetch?: typeof fetch, clientName: string, clientVersion: string }} o
 */
export function createMcpClient(o) {
  let id = 0;
  async function rpc(method, params) {
    const token = await o.token();
    const res = await request(
      {
        method: "POST",
        url: o.url,
        headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream", ...(o.headers ?? {}) },
        body: { jsonrpc: "2.0", id: ++id, method, params: params ?? {} },
        timeoutMs: 180_000,
        retries: 0,
      },
      { fetch: o.fetch },
    ).catch((e) => {
      if (e.status === 401) throw new CliError("The MCP server refused the sign-in", { code: "unauthorized", exit: EXIT.auth, next: "Run the login command again." });
      throw e;
    });
    const msg = res.data ?? lastSseMessage(res.text ?? "");
    if (!msg) throw new CliError("The MCP server sent an answer this CLI can't read", { code: "bad_response" });
    if (msg.error) throw new CliError(msg.error.message ?? "The MCP server refused", { code: `rpc_${msg.error.code ?? "error"}`, exit: msg.error.code === -32001 ? EXIT.auth : EXIT.error });
    return msg.result;
  }
  return {
    /** Every tool this sign-in may use, with its JSON Schema. */
    async listTools() {
      const tools = [];
      let cursor;
      do {
        const result = await rpc("tools/list", cursor ? { cursor } : {});
        tools.push(...(result?.tools ?? []));
        cursor = result?.nextCursor;
      } while (cursor);
      return tools;
    },
    /** Runs one tool; answers { ok, data, text } (data: structuredContent when sent). */
    async callTool(name, args) {
      const result = await rpc("tools/call", { name, arguments: args ?? {} });
      const text = (result?.content ?? [])
        .filter((c) => c.type === "text")
        .map((c) => c.text)
        .join("\n");
      return { ok: !result?.isError, data: result?.structuredContent ?? null, text, raw: result };
    },
  };
}

/** The last JSON-RPC message in a text/event-stream body. */
export function lastSseMessage(text) {
  let last = null;
  for (const block of text.split(/\n\n+/)) {
    const data = block
      .split("\n")
      .filter((l) => l.startsWith("data:"))
      .map((l) => l.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      const msg = JSON.parse(data);
      if (msg && (msg.result !== undefined || msg.error !== undefined)) last = msg;
    } catch {}
  }
  return last;
}

/**
 * Tools ranked for a query: every word must appear in the name, title or
 * description; name hits rank first.
 * @param {any[]} tools
 * @param {string} query
 */
export function searchTools(tools, query) {
  const words = String(query ?? "")
    .toLowerCase()
    .split(/[\s_-]+/)
    .filter(Boolean);
  if (!words.length) return tools;
  const scored = [];
  for (const t of tools) {
    const name = String(t.name).toLowerCase().replace(/_/g, " ");
    const hay = `${name} ${String(t.title ?? "").toLowerCase()} ${String(t.description ?? "").toLowerCase()}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = words.reduce((s, w) => s + (name.includes(w) ? 3 : 0) + (String(t.title ?? "").toLowerCase().includes(w) ? 2 : 0) + 1, 0);
    scored.push({ t, score });
  }
  return scored.sort((a, b) => b.score - a.score || a.t.name.localeCompare(b.t.name)).map((s) => s.t);
}

/**
 * Tool arguments from --flags, typed by the tool's input schema:
 * --template-id 12 → { templateId: 12 } when the schema says number, and
 * the snake/camel/kebab spelling the schema uses.
 * @param {Record<string, string[]>} extra  flags the command didn't declare
 * @param {any} schema
 */
export function toolArgs(extra, schema) {
  const props = schema?.properties ?? {};
  const names = Object.keys(props);
  const norm = (s) => s.toLowerCase().replace(/[-_]/g, "");
  /** @type {Record<string, any>} */
  const out = {};
  for (const [flag, values] of Object.entries(extra)) {
    const key = names.find((n) => norm(n) === norm(flag)) ?? flag;
    const type = props[key]?.type;
    const one = (v) => coerceTo(type, v, key);
    out[key] = type === "array" && values.length > 1 ? values.flatMap((v) => one(v)) : one(values[values.length - 1]);
  }
  return out;
}

function coerceTo(type, raw, key) {
  const types = Array.isArray(type) ? type : [type];
  if (types.includes("number") || types.includes("integer")) {
    const n = Number(raw);
    if (Number.isFinite(n)) return n;
  }
  if (types.includes("boolean") && (raw === "true" || raw === "false")) return raw === "true";
  if (types.includes("object") || types.includes("array")) {
    try {
      const v = JSON.parse(raw);
      return types.includes("array") && !Array.isArray(v) ? [v] : v;
    } catch {
      if (types.includes("array")) return raw.split(",").map((s) => s.trim());
      throw new CliError(`--${key} takes JSON`, { code: "usage", exit: EXIT.usage });
    }
  }
  return raw;
}
