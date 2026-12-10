// The command line, read against the command table: the longest command
// name that matches, then its arguments and flags. No dependency, so the
// published CLIs install fast with npx.

import { usageError } from "./errors.js";

/**
 * @typedef {{ type?: "string" | "boolean" | "number", short?: string, summary: string, multiple?: boolean, default?: any, choices?: string[], hidden?: boolean, placeholder?: string }} FlagSpec
 * @typedef {{ name: string, summary: string, required?: boolean, variadic?: boolean }} ArgSpec
 * @typedef {{ name: string, summary: string, description?: string, args?: ArgSpec[], flags?: Record<string, FlagSpec>, examples?: string[], group?: string, hidden?: boolean, aliasOf?: string, passthrough?: boolean, auth?: boolean, run: (ctx: any) => Promise<any> }} CommandSpec
 */

/** Flags every command takes. */
export const GLOBAL_FLAGS = /** @type {Record<string, FlagSpec>} */ ({
  json: { type: "boolean", summary: "Print JSON (the default when output isn't a terminal)" },
  human: { type: "boolean", summary: "Print for people even when output isn't a terminal" },
  help: { type: "boolean", short: "h", summary: "Show help for the command" },
  yes: { type: "boolean", short: "y", summary: "Don't ask to confirm (for scripts and agents)" },
  "api-key": { type: "string", summary: "Use this API key for this call (or set the environment variable)", placeholder: "key" },
  profile: { type: "string", summary: "Use a saved profile other than the current one", placeholder: "name" },
  "no-color": { type: "boolean", summary: "No colors" },
});

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

/**
 * Finds the command: the longest run of words that names one.
 * @param {string[]} argv
 * @param {CommandSpec[]} commands
 * @returns {{ command: CommandSpec | null, rest: string[], words: string[] }}
 */
export function findCommand(argv, commands) {
  // Switches before the command (orshot --json whoami) stay with it.
  let lead = 0;
  while (lead < argv.length && argv[lead].startsWith("-")) lead++;
  const leading = argv.slice(0, lead);
  const tail = argv.slice(lead);
  const words = [];
  for (const a of tail) {
    if (a.startsWith("-")) break;
    words.push(a);
  }
  for (let n = words.length; n > 0; n--) {
    const command = commands.find((c) => c.name === words.slice(0, n).join(" "));
    if (command) return { command, rest: [...leading, ...tail.slice(n)], words: words.slice(0, n) };
  }
  return { command: null, rest: argv, words };
}

/** Coerces one flag value to its type. */
function coerce(name, spec, raw) {
  if (spec.type === "number") {
    const n = Number(raw);
    if (!Number.isFinite(n)) throw usageError(`--${name} takes a number, not "${raw}"`);
    return n;
  }
  if (spec.choices && !spec.choices.includes(raw)) throw usageError(`--${name} takes one of: ${spec.choices.join(", ")}`);
  return raw;
}

/**
 * Reads arguments and flags for one command.
 * @param {string[]} argv  what follows the command's name
 * @param {CommandSpec} command
 * @returns {{ args: Record<string, any>, flags: Record<string, any>, extra: Record<string, string[]> }}
 */
export function parseArgs(argv, command) {
  const specs = { ...GLOBAL_FLAGS, ...(command.flags ?? {}) };
  const byShort = Object.fromEntries(Object.entries(specs).filter(([, s]) => s.short).map(([n, s]) => [s.short, n]));
  /** @type {Record<string, any>} */
  const flags = {};
  /** @type {Record<string, string[]>} */
  const extra = {};
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i];
    if (token === "--") {
      positional.push(...argv.slice(i + 1));
      break;
    }
    if (!token.startsWith("-") || token === "-") {
      positional.push(token);
      continue;
    }
    let name;
    let value;
    if (token.startsWith("--")) {
      const eq = token.indexOf("=");
      name = eq > 0 ? token.slice(2, eq) : token.slice(2);
      value = eq > 0 ? token.slice(eq + 1) : undefined;
    } else {
      const short = token.slice(1, 2);
      name = byShort[short];
      value = token.length > 2 ? token.slice(2).replace(/^=/, "") : undefined;
      if (!name) throw usageError(`Unknown flag -${short}`, `Run with --help to see the flags of "${command.name}".`);
    }
    let spec = specs[name];
    if (!spec && name.startsWith("no-") && specs[name.slice(3)]?.type === "boolean") {
      flags[camel(name.slice(3))] = false;
      continue;
    }
    if (!spec) {
      if (command.passthrough) {
        if (value === undefined && argv[i + 1] !== undefined && !argv[i + 1].startsWith("--")) value = argv[++i];
        (extra[name] ??= []).push(value ?? "true");
        continue;
      }
      throw usageError(`Unknown flag --${name}`, `Run "${command.name} --help" to see its flags.`);
    }
    if (spec.type === "boolean") {
      if (value !== undefined && !["true", "false", "1", "0"].includes(value)) throw usageError(`--${name} is a switch: use --${name} or --no-${name}`);
      flags[camel(name)] = value === undefined ? true : value === "true" || value === "1";
      continue;
    }
    if (value === undefined) {
      if (argv[i + 1] === undefined) throw usageError(`--${name} needs a value`);
      value = argv[++i];
    }
    const v = coerce(name, spec, value);
    if (spec.multiple) (flags[camel(name)] ??= []).push(v);
    else flags[camel(name)] = v;
  }
  for (const [name, spec] of Object.entries(specs)) {
    const key = camel(name);
    if (flags[key] === undefined && spec.default !== undefined) flags[key] = spec.default;
  }
  /** @type {Record<string, any>} */
  const args = {};
  const argSpecs = command.args ?? [];
  if (flags.help) return { args, flags, extra };
  for (let i = 0; i < argSpecs.length; i++) {
    const a = argSpecs[i];
    if (a.variadic) {
      args[camel(a.name)] = positional.slice(i);
      if (a.required && !args[camel(a.name)].length) throw usageError(`Missing <${a.name}>`, `Usage: ${usageLine(command)}`);
      positional.length = 0;
      break;
    }
    const value = positional.shift();
    if (value === undefined && a.required) throw usageError(`Missing <${a.name}>`, `Usage: ${usageLine(command)}`);
    args[camel(a.name)] = value;
  }
  if (positional.length) throw usageError(`Unexpected argument "${positional[0]}"`, `Usage: ${usageLine(command)}`);
  return { args, flags, extra };
}

/** "orshot templates get <id> [flags]" without the CLI name. */
export function usageLine(command) {
  const args = (command.args ?? []).map((a) => (a.required ? `<${a.name}${a.variadic ? "..." : ""}>` : `[${a.name}${a.variadic ? "..." : ""}]`));
  const hasFlags = Object.keys(command.flags ?? {}).length > 0 || command.passthrough;
  return [command.name, ...args, hasFlags ? "[flags]" : ""].filter(Boolean).join(" ");
}

/**
 * key=value pairs (-m headline="Big sale" -m page2@title=Hi) into an object.
 * Values that read as JSON (numbers, true/false, null, [..], {..}) are parsed;
 * @file reads a file's text.
 * @param {string[] | undefined} pairs
 * @param {(path: string) => string} [readFile]
 */
export function keyValues(pairs, readFile) {
  /** @type {Record<string, any>} */
  const out = {};
  for (const pair of pairs ?? []) {
    const eq = pair.indexOf("=");
    if (eq <= 0) throw usageError(`"${pair}" should be key=value`);
    const key = pair.slice(0, eq);
    let raw = pair.slice(eq + 1);
    if (raw.startsWith("@") && readFile) raw = readFile(raw.slice(1));
    out[key] = parseValue(raw);
  }
  return out;
}

/** A flag value as JSON when it is JSON, else the text. */
export function parseValue(raw) {
  if (/^(-?\d+(\.\d+)?|true|false|null)$/.test(raw) || /^[[{]/.test(raw.trim())) {
    try {
      return JSON.parse(raw);
    } catch {}
  }
  return raw;
}

/** An example as typed: "$ ..." is a whole shell line; anything else follows the bin. */
export const exampleLine = (bin, e) => (e.startsWith("$ ") ? e.slice(2) : `${bin} ${e}`);
