// `agent setup`: puts the product's hosted MCP server and its agent skills
// into the coding agents on this machine, so an agent can work with the
// product without this CLI too. It runs the same commands the skills repo's
// README gives, and writes Cursor's mcp.json; anything it can't do it prints.

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { CliError, EXIT } from "./errors.js";

/** True when a command is on PATH. */
export function onPath(cmd) {
  const r = spawnSync(process.platform === "win32" ? "where" : "which", [cmd], { stdio: "ignore" });
  return r.status === 0;
}

/**
 * @param {{ product: string, server: string, mcpUrl: string, skillsRepo: string }} p
 *   server: the MCP server's name in the agent's config (orshot, muzekit)
 */
export function agentSetupCommand(p) {
  return {
    name: "agent setup",
    group: "Agents",
    summary: `Add the ${p.product} MCP server and agent skills to Claude Code, Cursor and other coding agents`,
    description: `Adds ${p.mcpUrl} as an MCP server (sign-in happens in the agent, with OAuth) and installs the skills from github.com/${p.skillsRepo}. With --dry-run it only prints what it would do.`,
    flags: {
      client: { type: "string", multiple: true, choices: ["claude", "cursor", "skills"], summary: "Only these (repeatable); default: every one found" },
      "dry-run": { type: "boolean", summary: "Print the steps without running them" },
      status: { type: "boolean", summary: "Only report what is set up already" },
    },
    examples: ["agent setup", "agent setup --client claude", "agent setup --dry-run --json"],
    auth: false,
    run: async ({ flags, out, home = homedir() }) => {
      const want = (c) => !flags.client?.length || flags.client.includes(c);
      const cursorFile = join(home, ".cursor", "mcp.json");
      const steps = [];
      if (want("claude")) {
        const has = onPath("claude");
        const cmd = ["claude", "mcp", "add", "--transport", "http", "--scope", "user", p.server, p.mcpUrl];
        steps.push({ client: "claude", found: has, already: has ? claudeHas(p.server) : false, command: cmd.join(" "), run: () => spawnSync(cmd[0], cmd.slice(1), { stdio: out.json ? "ignore" : "inherit" }).status === 0 });
      }
      if (want("cursor")) {
        const has = existsSync(join(home, ".cursor"));
        const current = readJson(cursorFile);
        steps.push({
          client: "cursor",
          found: has,
          already: Boolean(current?.mcpServers?.[p.server]),
          command: `add "${p.server}": { "url": "${p.mcpUrl}" } to ${cursorFile}`,
          run: () => {
            const next = readJson(cursorFile) ?? {};
            next.mcpServers = { ...(next.mcpServers ?? {}), [p.server]: { url: p.mcpUrl } };
            mkdirSync(dirname(cursorFile), { recursive: true });
            writeFileSync(cursorFile, `${JSON.stringify(next, null, 2)}\n`);
            return true;
          },
        });
      }
      if (want("skills")) {
        const cmd = ["npx", "-y", "skills", "add", p.skillsRepo];
        steps.push({ client: "skills", found: onPath("npx"), already: false, command: cmd.join(" "), run: () => spawnSync(cmd[0], cmd.slice(1), { stdio: out.json || !out.tty ? "ignore" : "inherit" }).status === 0 });
      }
      const report = [];
      for (const s of steps) {
        if (flags.status || flags.dryRun || !s.found || s.already) {
          report.push({ client: s.client, found: s.found, done: s.already, command: s.command, ...(flags.dryRun && s.found && !s.already ? { would_run: true } : {}) });
          continue;
        }
        if (s.client === "skills" && !out.tty && !flags.yes) {
          report.push({ client: s.client, found: true, done: false, command: s.command, skipped: "the skills installer asks questions: run it in a terminal, or pass --yes" });
          continue;
        }
        out.info(`→ ${s.command}`);
        report.push({ client: s.client, found: true, done: Boolean(s.run()), command: s.command });
      }
      if (!report.length) throw new CliError("Nothing to set up", { code: "usage", exit: EXIT.usage });
      out.result(
        { mcp_url: p.mcpUrl, steps: report, next: `Open your agent and sign in to ${p.product} when it asks (in Claude Code: /mcp, then Authenticate).` },
        (r, c) =>
          [
            ...r.steps.map((s) => `${s.done ? c.green("✓") : s.found ? c.yellow("•") : c.dim("–")} ${s.client}: ${s.done ? "set up" : !s.found ? `not found (to do it by hand: ${s.command})` : s.skipped ?? s.command}`),
            "",
            r.next,
          ].join("\n"),
      );
    },
  };
}

function claudeHas(server) {
  const r = spawnSync("claude", ["mcp", "get", server], { stdio: "ignore", timeout: 15_000 });
  return r.status === 0;
}

function readJson(file) {
  try {
    return JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
}
