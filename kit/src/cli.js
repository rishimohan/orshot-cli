// The runner: finds the command, reads its flags, runs it, prints the result
// or the error, and answers the exit code. Help and `commands --json` come
// from the same table, so agents can read every command, flag and example.

import { readFileSync } from "node:fs";
import { GLOBAL_FLAGS, exampleLine, findCommand, keyValues, parseArgs, parseValue, usageLine } from "./args.js";
import { CliError, EXIT, usageError } from "./errors.js";
import { createOutput } from "./output.js";
import { searchTools, toolArgs } from "./mcp.js";

/**
 * @param {{ bin: string, product: string, version: string, tagline: string, docsUrl: string, commands: any[], context?: (base: any) => Promise<any> | any, footer?: string }} spec
 */
export function createCli(spec) {
  const builtins = [
    {
      name: "help",
      group: "Help",
      summary: "Show help for a command",
      args: [{ name: "command", summary: "The command, e.g. templates list", variadic: true }],
      auth: false,
      run: async ({ args, out }) => {
        const words = args.command ?? [];
        if (!words.length) return out.write(topHelp());
        const { command } = findCommand(words, all);
        if (!command) throw usageError(`No command "${words.join(" ")}"`, `Run "${spec.bin} help" to list commands.`);
        out.write(commandHelp(command, out.c));
      },
    },
    {
      name: "commands",
      group: "Help",
      summary: "List every command with its arguments and flags (JSON for agents)",
      auth: false,
      run: async ({ out }) =>
        out.result(
          {
            bin: spec.bin,
            version: spec.version,
            exit_codes: EXIT,
            global_flags: GLOBAL_FLAGS,
            commands: all
              .filter((c) => !c.hidden)
              .map((c) => ({ name: c.name, usage: `${spec.bin} ${usageLine(c)}`, summary: c.summary, description: c.description, group: c.group, args: c.args ?? [], flags: c.flags ?? {}, examples: (c.examples ?? []).map((e) => exampleLine(spec.bin, e)), needs_auth: c.auth !== false })),
          },
          () => topHelp(),
        ),
    },
    { name: "version", group: "Help", summary: "Print the version", auth: false, run: async ({ out }) => out.result({ version: spec.version }, () => `${spec.bin} ${spec.version}`) },
  ];
  const all = [...spec.commands, ...builtins];

  function topHelp() {
    const groups = [...new Set(all.filter((c) => !c.hidden).map((c) => c.group ?? "Other"))];
    const width = Math.max(...all.filter((c) => !c.hidden).map((c) => c.name.length)) + 2;
    return [
      `${spec.product} CLI ${spec.version}: ${spec.tagline}`,
      "",
      `Usage: ${spec.bin} <command> [flags]`,
      ...groups.flatMap((g) => ["", `${g}:`, ...all.filter((c) => !c.hidden && (c.group ?? "Other") === g).map((c) => `  ${c.name.padEnd(width)}${c.summary}`)]),
      "",
      `Output is JSON when it isn't a terminal (or with --json); errors go to stderr with an exit code:`,
      `  0 ok, 1 API error, 2 usage, 3 sign-in, 4 plan or permission, 5 rate limited, 6 network.`,
      spec.footer ?? "",
      `Run "${spec.bin} <command> --help" for a command's flags, "${spec.bin} commands --json" for all of them.`,
      `Docs: ${spec.docsUrl}`,
    ]
      .filter((l) => l !== null)
      .join("\n");
  }

  function commandHelp(c, colors) {
    const flags = Object.entries(c.flags ?? {}).filter(([, s]) => !s.hidden);
    const line = (n, s) => `  --${n}${s.short ? `, -${s.short}` : ""}${s.type && s.type !== "boolean" ? ` <${s.placeholder ?? (s.choices ? s.choices.join("|") : s.type === "number" ? "n" : "value")}>` : ""}`;
    const rows = [...flags.map(([n, s]) => [line(n, s), s.summary + (s.default !== undefined && s.type !== "boolean" ? ` (default ${s.default})` : "")]), ...Object.entries(GLOBAL_FLAGS).map(([n, s]) => [line(n, s), s.summary])];
    const w = Math.max(...rows.map((r) => r[0].length)) + 2;
    return [
      `${colors.bold(`${spec.bin} ${usageLine(c)}`)}`,
      "",
      c.description ?? c.summary,
      ...(c.args?.length ? ["", "Arguments:", ...c.args.map((a) => `  ${(a.required ? `<${a.name}>` : `[${a.name}]`).padEnd(w - 2)}${a.summary}`)] : []),
      ...(flags.length ? ["", "Flags:", ...rows.slice(0, flags.length).map(([a, b]) => `${a.padEnd(w)}${b}`)] : []),
      ...(c.passthrough ? ["", "Any other --name=value flags are passed on (see the description)."] : []),
      "",
      "Flags on every command:",
      ...rows.slice(flags.length).map(([a, b]) => `${a.padEnd(w)}${b}`),
      ...(c.examples?.length ? ["", "Examples:", ...c.examples.map((e) => `  ${exampleLine(spec.bin, e)}`)] : []),
    ].join("\n");
  }

  /**
   * @param {string[]} argv
   * @param {{ stdout?: any, stderr?: any, env?: NodeJS.ProcessEnv, fetch?: typeof fetch }} [io]
   * @returns {Promise<number>} the exit code
   */
  async function run(argv, io = {}) {
    const env = io.env ?? process.env;
    let out = createOutput({ json: argv.includes("--json"), human: argv.includes("--human"), noColor: argv.includes("--no-color") }, io);
    try {
      if (argv.every((a) => a.startsWith("-") && a !== "--version" && a !== "-v")) {
        out.write(topHelp());
        return EXIT.ok;
      }
      if (argv[0] === "--version" || argv[0] === "-v") {
        out.result({ version: spec.version }, () => `${spec.bin} ${spec.version}`);
        return EXIT.ok;
      }
      const { command, rest, words } = findCommand(argv, all);
      if (!command) {
        const prefix = words.join(" ");
        const near = all.filter((c) => !c.hidden && prefix && c.name.startsWith(words[0]));
        throw usageError(
          words.length ? `No command "${prefix}"` : "Name a command",
          near.length ? `Did you mean: ${near.map((c) => `${spec.bin} ${c.name}`).join(", ")}?` : `Run "${spec.bin} help" to list commands.`,
        );
      }
      const target = command.aliasOf ? (all.find((c) => c.name === command.aliasOf) ?? command) : command;
      const { args, flags, extra } = parseArgs(rest, command);
      out = createOutput(flags, io);
      if (flags.help) {
        out.write(commandHelp(command, out.c));
        return EXIT.ok;
      }
      const base = { args, flags, extra, out, env, fetch: io.fetch, command: target, bin: spec.bin, readFile: (p) => readFileSync(p, "utf8"), ...(io.context ?? {}) };
      const ctx = spec.context ? { ...base, ...(await spec.context(base)) } : base;
      await (command.run ?? target.run)(ctx);
      return EXIT.ok;
    } catch (error) {
      const err = error instanceof CliError ? error : new CliError(error?.message ?? String(error), { code: "internal" });
      if (!(error instanceof CliError) && env.DEBUG) out.notice(String(error?.stack ?? error));
      out.error(err);
      return err.exit;
    }
  }

  return { run, commands: all, topHelp };
}

/**
 * `tools list|search|describe|run`: every operation of the product's hosted
 * MCP server, read live with this sign-in.
 * @param {{ product: string, mcp: (ctx: any) => Promise<ReturnType<typeof import("./mcp.js").createMcpClient>>, extraArgs?: (ctx: any, tool: any) => Record<string, any> }} o
 */
export function toolsCommands(o) {
  const common = { group: "Every operation (live)", auth: true };
  const brief = (t) => ({ name: t.name, title: t.title ?? t.annotations?.title ?? null, read_only: Boolean(t.annotations?.readOnlyHint), summary: firstSentence(t.description) });
  return [
    {
      ...common,
      name: "tools list",
      summary: `List every ${o.product} operation this sign-in can run (live from the MCP server)`,
      flags: { full: { type: "boolean", summary: "Include each tool's description and input schema" } },
      examples: ["tools list", "tools list --json --full"],
      run: async (ctx) => {
        const tools = await (await o.mcp(ctx)).listTools();
        ctx.out.result(ctx.flags.full ? tools : tools.map(brief), (rows, c) => rows.map((t) => `${c.bold(t.name)}${t.read_only ? "" : c.yellow(" (changes data)")}\n  ${t.summary}`).join("\n"));
      },
    },
    {
      ...common,
      name: "tools search",
      summary: "Find operations by what they do",
      args: [{ name: "query", summary: "Words to look for", required: true, variadic: true }],
      examples: ["tools search brand colors", "tools search schedule post"],
      run: async (ctx) => {
        const hits = searchTools(await (await o.mcp(ctx)).listTools(), ctx.args.query.join(" ")).slice(0, 15);
        if (!hits.length) throw new CliError(`No operation matches "${ctx.args.query.join(" ")}"`, { code: "no_results", next: `Run "${ctx.bin} tools list" to see them all.` });
        ctx.out.result(hits.map(brief), (rows, c) => rows.map((t) => `${c.bold(t.name)}${t.read_only ? "" : c.yellow(" (changes data)")}\n  ${t.summary}`).join("\n"));
      },
    },
    {
      ...common,
      name: "tools describe",
      summary: "Show one operation's description and arguments",
      args: [{ name: "name", summary: "The operation's name (from tools list)", required: true }],
      examples: ["tools describe render_template"],
      run: async (ctx) => {
        const tool = await findTool(o, ctx, ctx.args.name);
        ctx.out.result(tool, (t, c) => {
          const props = t.inputSchema?.properties ?? {};
          const req = new Set(t.inputSchema?.required ?? []);
          return [
            c.bold(t.name),
            "",
            t.description ?? "",
            "",
            "Arguments (pass as --name value, or all at once with --args '{...}'):",
            ...Object.entries(props).map(([k, s]) => `  --${k}${req.has(k) ? c.yellow(" (required)") : ""} ${c.dim(typeLabel(s))}\n      ${firstSentence(s.description ?? "")}`),
            "",
            `Run: ${ctx.bin} tools run ${t.name} ${[...req].map((k) => `--${k} <value>`).join(" ")}`.trim(),
          ].join("\n");
        });
      },
    },
    {
      ...common,
      name: "tools run",
      summary: "Run one operation",
      description:
        "Runs an operation of the hosted MCP server. Pass its arguments as --name value (typed by the operation's schema: numbers, true/false, JSON for objects and arrays), or all at once with --args '{...}' or --args-file. Operations that change data ask first unless --yes.",
      args: [{ name: "name", summary: "The operation's name (from tools list)", required: true }],
      flags: {
        args: { type: "string", summary: "Every argument as one JSON object", placeholder: "json" },
        "args-file": { type: "string", summary: "Read the JSON arguments from a file", placeholder: "path" },
      },
      passthrough: true,
      examples: ["tools run list_templates", `tools run get_brand_kit --json`, `tools run render_template --args '{"templateId": 123}'`],
      run: async (ctx) => {
        const client = await o.mcp(ctx);
        const tool = await findTool(o, ctx, ctx.args.name);
        let args = {};
        if (ctx.flags.argsFile) args = parseJson(ctx.readFile(ctx.flags.argsFile), "--args-file");
        if (ctx.flags.args) args = { ...args, ...parseJson(ctx.flags.args, "--args") };
        args = { ...(o.extraArgs?.(ctx, tool) ?? {}), ...args, ...toolArgs(ctx.extra, tool.inputSchema) };
        const writes = !tool.annotations?.readOnlyHint;
        if (writes && tool.annotations?.destructiveHint && !ctx.flags.yes) {
          if (!ctx.out.tty || ctx.out.json) throw new CliError(`${tool.name} changes or removes data`, { code: "confirmation_required", exit: EXIT.usage, next: "Add --yes to run it." });
          if (!(await confirm(`Run ${tool.name}? It changes or removes data. [y/N] `))) throw new CliError("Cancelled", { code: "cancelled", exit: EXIT.usage });
        }
        const r = await client.callTool(tool.name, args);
        if (!r.ok) throw new CliError(r.data?.error?.message ?? r.data?.message ?? (r.text || "The operation failed"), { code: r.data?.error?.code ?? r.data?.code ?? "tool_error", next: r.data?.next ?? r.data?.error?.next, details: r.data ?? undefined });
        ctx.out.result(r.data ?? { text: r.text }, () => r.text || JSON.stringify(r.data, null, 2));
      },
    },
  ];
}

async function findTool(o, ctx, name) {
  const tools = await (await o.mcp(ctx)).listTools();
  const tool = tools.find((t) => t.name === name) ?? tools.find((t) => t.name === `${ctx.bin}_${name}`);
  if (tool) return tool;
  const near = searchTools(tools, String(name).replace(/^[a-z]+_/, "")).slice(0, 5);
  throw new CliError(`No operation "${name}"`, { code: "unknown_tool", exit: EXIT.usage, next: near.length ? `Did you mean: ${near.map((t) => t.name).join(", ")}?` : `Run "${ctx.bin} tools list".` });
}

/**
 * `api get|post|patch|put|delete <path>`: any REST call with this sign-in, like `stripe get`.
 * @param {{ product: string, call: (ctx: any, method: string, path: string, o: { query?: any, body?: any, headers?: Record<string, string> }) => Promise<{ data: any, status: number }> , example: string }} o
 */
export function apiCommands(o) {
  return ["get", "post", "patch", "put", "delete"].map((method) => ({
    name: `api ${method}`,
    group: "Every operation (live)",
    summary: `Send a ${method.toUpperCase()} to the ${o.product} API with this sign-in`,
    description: `Sends ${method.toUpperCase()} <path> to the ${o.product} REST API and prints the JSON answer. Paths start with /v1. ${method === "get" || method === "delete" ? "Query values: -q key=value." : "Body: -d key=value (repeatable, values typed as JSON) or --data '{...}' / --data @file.json."}`,
    args: [{ name: "path", summary: "The path, e.g. /v1/templates", required: true }],
    flags: {
      query: { type: "string", short: "q", multiple: true, summary: "Query value key=value (repeatable)", placeholder: "key=value" },
      ...(method === "get" || method === "delete"
        ? {}
        : { field: { type: "string", short: "d", multiple: true, summary: "Body value key=value, nested with dots: style.color=red (repeatable)", placeholder: "key=value" }, data: { type: "string", summary: "The whole JSON body, or @file", placeholder: "json" } }),
      header: { type: "string", short: "H", multiple: true, summary: "Extra header Name: value (repeatable)", placeholder: "header" },
    },
    examples: o.example ? [o.example.replace("{method}", method)] : [],
    auth: true,
    run: async (ctx) => {
      const path = ctx.args.path.startsWith("/") ? ctx.args.path : `/${ctx.args.path}`;
      const query = keyValues(ctx.flags.query);
      let body;
      if (ctx.flags.data) body = parseJson(ctx.flags.data.startsWith("@") ? ctx.readFile(ctx.flags.data.slice(1)) : ctx.flags.data, "--data");
      if (ctx.flags.field?.length) body = deepSet(body ?? {}, ctx.flags.field);
      const headers = Object.fromEntries((ctx.flags.header ?? []).map((h) => [h.slice(0, h.indexOf(":")).trim().toLowerCase(), h.slice(h.indexOf(":") + 1).trim()]).filter(([k]) => k));
      const res = await o.call(ctx, method.toUpperCase(), path, { query, body, headers });
      ctx.out.result(res.data, (d) => JSON.stringify(d, null, 2));
    },
  }));
}

/** -d a.b=1 -d c=x → { a: { b: 1 }, c: "x" } */
export function deepSet(target, pairs) {
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw usageError(`"${pair}" should be key=value`);
    const keys = pair.slice(0, eq).split(".");
    let node = target;
    keys.slice(0, -1).forEach((k) => (node = node[k] = node[k] && typeof node[k] === "object" ? node[k] : {}));
    node[keys[keys.length - 1]] = parseValue(pair.slice(eq + 1));
  }
  return target;
}

export function parseJson(text, label) {
  try {
    return JSON.parse(text);
  } catch (e) {
    throw usageError(`${label} isn't valid JSON (${e.message})`);
  }
}

const firstSentence = (s) => {
  const t = String(s ?? "").replace(/\s+/g, " ").trim();
  const m = /^(.{20,220}?[.!?])(\s|$)/.exec(t);
  return m ? m[1] : t.slice(0, 220);
};

const typeLabel = (s) => (s.enum ? s.enum.join("|") : Array.isArray(s.type) ? s.type.join("|") : (s.type ?? "any"));

/** Asks yes/no on the terminal. */
export async function confirm(question) {
  if (!process.stdin.isTTY) return false;
  process.stderr.write(question);
  return new Promise((resolve) => {
    process.stdin.resume();
    process.stdin.once("data", (d) => {
      process.stdin.pause();
      resolve(/^y(es)?$/i.test(String(d).trim()));
    });
  });
}
