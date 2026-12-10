// What a command prints. JSON for agents and scripts (the default when
// stdout isn't a terminal, or with --json); a readable form for people.
// Results go to stdout, progress and errors to stderr, so a pipe only ever
// carries the result.

import { spawn } from "node:child_process";

/**
 * @param {{ json?: boolean, human?: boolean, noColor?: boolean }} flags
 * @param {{ stdout?: NodeJS.WriteStream, stderr?: NodeJS.WriteStream, env?: NodeJS.ProcessEnv }} [io]
 */
export function createOutput(flags, io = {}) {
  const stdout = io.stdout ?? process.stdout;
  const stderr = io.stderr ?? process.stderr;
  const env = io.env ?? process.env;
  const tty = Boolean(stdout.isTTY);
  const json = flags.json ? true : flags.human ? false : !tty;
  const color = !json && tty && !flags.noColor && !env.NO_COLOR && env.TERM !== "dumb";
  const paint = (code) => (s) => (color ? `\x1b[${code}m${s}\x1b[0m` : String(s));
  const c = { bold: paint("1"), dim: paint("2"), green: paint("32"), yellow: paint("33"), red: paint("31"), cyan: paint("36"), underline: paint("4") };

  return {
    json,
    tty,
    color,
    c,
    /** One result: JSON in JSON mode, `human` (text or a function making it) otherwise. */
    result(data, human) {
      if (json) {
        stdout.write(`${JSON.stringify(data ?? null, null, 2)}\n`);
        return;
      }
      const text = typeof human === "function" ? human(data, c) : human;
      stdout.write(`${text ?? formatValue(data, c)}\n`);
    },
    /** Raw text to stdout (markdown docs, a file's contents). */
    write(text) {
      stdout.write(text.endsWith("\n") ? text : `${text}\n`);
    },
    /** Progress for people, on stderr; silent in JSON mode so agents read one thing. */
    info(text) {
      if (!json) stderr.write(`${text}\n`);
    },
    /** A notice even in JSON mode (stderr: never mixed into the result). */
    notice(text) {
      stderr.write(`${text}\n`);
    },
    error(err) {
      if (json) {
        stderr.write(`${JSON.stringify(typeof err.toJSON === "function" ? err.toJSON() : { error: { code: "error", message: String(err.message ?? err) } })}\n`);
        return;
      }
      stderr.write(`${c.red("Error:")} ${err.message}${err.code && err.code !== "error" && err.code !== "usage" ? c.dim(` (${err.code})`) : ""}\n`);
      if (err.next) stderr.write(`${err.next}\n`);
      if (err.docsUrl) stderr.write(`${c.dim(`Docs: ${err.docsUrl}`)}\n`);
    },
    /** Long text through a pager when a person reads it in a terminal. */
    async page(text, { pager = true } = {}) {
      const rows = stdout.rows ?? 40;
      if (!tty || json || !pager || text.split("\n").length < rows - 2) return this.write(text);
      const cmd = env.PAGER || "less";
      await new Promise((resolve) => {
        const child = spawn(cmd, cmd === "less" ? ["-R", "-F", "-X"] : [], { stdio: ["pipe", "inherit", "inherit"], shell: cmd !== "less" });
        child.on("error", () => {
          stdout.write(text);
          resolve(undefined);
        });
        child.on("close", resolve);
        child.stdin.on("error", () => {});
        child.stdin.end(text);
      });
    },
  };
}

/** A value for people: a table for a list of rows, key: value lines for an object. */
export function formatValue(data, c = { bold: String, dim: String }) {
  if (data == null) return "";
  if (typeof data !== "object") return String(data);
  if (Array.isArray(data)) return data.length ? table(data) : c.dim("(none)");
  return Object.entries(data)
    .filter(([, v]) => v !== undefined)
    .map(([k, v]) => `${c.bold(k)}: ${typeof v === "object" && v !== null ? JSON.stringify(v) : v}`)
    .join("\n");
}

/**
 * Rows as an aligned table.
 * @param {Record<string, any>[]} rows
 * @param {string[]} [columns]
 */
export function table(rows, columns) {
  if (!rows.length) return "(none)";
  const cols = columns ?? Object.keys(rows[0]).filter((k) => rows.some((r) => r[k] != null && typeof r[k] !== "object")).slice(0, 6);
  const cell = (v) => {
    const s = v == null ? "" : typeof v === "object" ? JSON.stringify(v) : String(v);
    return s.length > 60 ? `${s.slice(0, 57)}...` : s;
  };
  const widths = cols.map((k) => Math.max(k.length, ...rows.map((r) => cell(r[k]).length)));
  const line = (vals) => vals.map((v, i) => v.padEnd(widths[i])).join("  ").trimEnd();
  return [line(cols.map((k) => k.toUpperCase())), ...rows.map((r) => line(cols.map((k) => cell(r[k]))))].join("\n");
}
