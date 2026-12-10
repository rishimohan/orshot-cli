// Wiring Orshot into an app: `init` writes a render function in the app's own
// language (with the template's real fields when --template is given), and
// `context` hands an AI agent a brief of this account and the commands.

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { CliError, EXIT, detectStack } from "@cli/kit";
import { WORKSPACE_FLAG } from "../client.js";

const G = "Integrate";
const RENDER_URL = "https://api.orshot.com/v1/studio/render";
const DOCS = "https://orshot.com/docs/api-reference/render-from-studio-template";

const camel = (s) => s.replace(/[^A-Za-z0-9]+(.)?/g, (_, c) => (c ? c.toUpperCase() : "")).replace(/^[A-Z]/, (c) => c.toLowerCase());
const snake = (s) => s.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toLowerCase();

/** The render helper's source for a language, or null when we don't write one. */
export function helperSource({ language, typescript }, { templateId, fields, name }) {
  const id = templateId ?? "TEMPLATE_ID";
  const keys = fields.map((f) => f.key);
  const keyList = keys.length ? keys.join(", ") : "see `orshot templates fields <id>`";
  if (language === "node") {
    const type = typescript
      ? `export type ${name[0].toUpperCase()}${name.slice(1)}Values = {\n${keys.length ? keys.map((k) => `  ${JSON.stringify(k)}?: string | number | boolean;`).join("\n") : "  [key: string]: string | number | boolean;"}\n};\n\n`
      : "";
    const valuesType = typescript ? `: ${name[0].toUpperCase()}${name.slice(1)}Values` : "";
    const optsType = typescript ? `: { format?: string } ` : " ";
    const ret = typescript ? ": Promise<string>" : "";
    return {
      file: typescript ? "orshot.ts" : "orshot.js",
      code: `// Renders Orshot template ${id} and returns the file's URL.
// Values: ${keyList}. Docs: ${DOCS}
// ORSHOT_API_KEY stays on the server; never ship it to the browser.

${type}export async function ${name}(values${valuesType} = {}, { format = "png" }${optsType}= {})${ret} {
  const res = await fetch("${RENDER_URL}", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: \`Bearer \${process.env.ORSHOT_API_KEY}\` },
    body: JSON.stringify({ templateId: ${id}, modifications: values, response: { type: "url", format } }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(\`Orshot render failed (\${res.status}): \${body.error ?? JSON.stringify(body)}\`);
  return body.data.content;
}
`,
    };
  }
  if (language === "python") {
    const fn = snake(name);
    return {
      file: "orshot_render.py",
      code: `"""Renders Orshot template ${id} and returns the file's URL.

Values: ${keyList}. Docs: ${DOCS}
ORSHOT_API_KEY stays on the server.
"""
import json
import os
import urllib.request


def ${fn}(values: dict | None = None, format: str = "png") -> str:
    req = urllib.request.Request(
        "${RENDER_URL}",
        data=json.dumps({"templateId": ${id}, "modifications": values or {}, "response": {"type": "url", "format": format}}).encode(),
        headers={"Content-Type": "application/json", "Authorization": f"Bearer {os.environ['ORSHOT_API_KEY']}"},
        method="POST",
    )
    with urllib.request.urlopen(req, timeout=120) as res:
        return json.load(res)["data"]["content"]
`,
    };
  }
  return null;
}

const curlOf = (templateId, fields) =>
  `curl -X POST ${RENDER_URL} \\\n  -H "Authorization: Bearer $ORSHOT_API_KEY" -H "Content-Type: application/json" \\\n  -d '${JSON.stringify({ templateId: templateId ?? "TEMPLATE_ID", modifications: Object.fromEntries(fields.slice(0, 4).map((f) => [f.key, f.example ?? "..."])), response: { type: "url", format: "png" } })}'`;

export const integrateCommands = [
  {
    name: "init",
    group: G,
    summary: "Add a render function to the app in this folder (in its language, with the template's fields)",
    description:
      "Reads the project to pick its language, then writes one file with a function that renders your template through the API. With --template it names the template's real fields (read live). It never writes your API key: put ORSHOT_API_KEY in your server's env yourself. Languages without a helper get the curl call to port.",
    flags: {
      template: { type: "string", short: "t", summary: "The Studio template id to wire in", placeholder: "id" },
      dir: { type: "string", summary: "The project folder (default: here)", placeholder: "path" },
      path: { type: "string", summary: "Where to write the file (default lib/orshot.*)", placeholder: "path" },
      name: { type: "string", summary: "The function's name (default renderTemplate)", placeholder: "name" },
      "dry-run": { type: "boolean", summary: "Print the file instead of writing it" },
      force: { type: "boolean", summary: "Replace the file if it exists" },
      ...WORKSPACE_FLAG,
    },
    examples: ["init --template 1234", "init --template 1234 --name renderInvoice --dry-run --json"],
    run: async ({ flags, out, os }) => {
      const dir = resolve(flags.dir ?? ".");
      const project = detectStack(dir);
      let fields = [];
      let templateName = null;
      if (flags.template) {
        if (!/^\d+$/.test(flags.template)) throw new CliError("--template takes a Studio template id (a number)", { code: "usage", exit: EXIT.usage, next: "Find it: orshot templates list" });
        const { data } = await os.api("GET", "/v1/studio/template/modifications", { query: { templateId: flags.template } });
        const list = Array.isArray(data?.data) ? data.data : Array.isArray(data) ? data : [];
        fields = list.map((m) => ({ key: m.id ?? m.key, type: m.type ?? null, example: m.example ?? m.default ?? null })).filter((f) => f.key);
        templateName = (await os.api("GET", `/v1/studio/templates/${flags.template}`).catch(() => ({ data: {} }))).data?.name ?? null;
      }
      const name = camel(flags.name ?? "renderTemplate");
      const helper = helperSource(project, { templateId: flags.template, fields, name });
      const result = { project, template: flags.template ? { id: Number(flags.template), name: templateName, fields } : null, file: null, env: "ORSHOT_API_KEY", next: [] };
      if (!helper) {
        result.file = { status: "manual", code: curlOf(flags.template, fields) };
        result.next.push("Port this call to your language: an HTTP POST with your key in the Authorization header.");
      } else {
        const rel = flags.path ?? join(project.srcDir ? "src/lib" : "lib", helper.file);
        const abs = resolve(dir, rel);
        if (flags.dryRun) result.file = { path: rel, status: "dry-run", code: helper.code };
        else if (existsSync(abs) && !flags.force) result.file = { path: rel, status: "exists", code: helper.code };
        else {
          mkdirSync(dirname(abs), { recursive: true });
          writeFileSync(abs, helper.code);
          result.file = { path: rel, status: "written" };
        }
      }
      if (!flags.template) result.next.push("Pick the template: orshot templates list, then orshot init --template <id> --force");
      result.next.push("Put ORSHOT_API_KEY in your server env (Settings → API Keys). Never commit it or send it to the browser.");
      result.next.push(`Try it: orshot render ${flags.template ?? "<id>"}${fields[0] ? ` -m ${fields[0].key}=...` : ""} --out test.png`);
      out.result(result, (r, c) => {
        const lines = [`${c.bold("Project")}: ${r.project.stack} (${r.project.language ?? "unknown"})`];
        if (r.template) lines.push(`${c.bold("Template")}: ${r.template.id}${r.template.name ? ` ${r.template.name}` : ""}, fields: ${r.template.fields.map((f) => f.key).join(", ") || "none"}`);
        if (r.file.status === "written") lines.push(`${c.green("✓")} Wrote ${r.file.path}`);
        else if (r.file.status === "exists") lines.push(`${c.yellow("!")} ${r.file.path} exists; --force replaces it. The code:\n\n${r.file.code}`);
        else lines.push(`\n${r.file.code}`);
        lines.push("", ...r.next.map((n) => `→ ${n}`));
        return lines.join("\n");
      });
    },
  },
  {
    name: "context",
    group: G,
    summary: "A short brief for an AI agent: account, workspace and the commands to use",
    flags: WORKSPACE_FLAG,
    auth: false,
    run: async ({ out, os }) => {
      const a = os.auth();
      let account = null;
      if (a) {
        try {
          const { data } = await os.api("GET", "/v1/me");
          const d = data?.data ?? {};
          account = { method: a.type === "key" ? "api_key" : "oauth", email: d.email ?? null, workspaces: (d.workspaces ?? []).map((w) => ({ id: w.id, name: w.name })), plan: d.plan?.title ?? null };
        } catch (e) {
          account = { error: e.code ?? e.message };
        }
      }
      const brief = {
        product: "Orshot: an API for automated image, PDF and video generation from templates.",
        signed_in: account,
        sign_in: "ORSHOT_API_KEY (agents, CI, servers) or `orshot login` (a person; adds workspaces and `orshot tools`).",
        commands: {
          find: "orshot templates list --search <text>; orshot templates fields <id>",
          render: "orshot render <id> -m key=value --format png --out file.png (videos: --format mp4, waits for the job)",
          integrate: "orshot init --template <id> (writes a render function for this app's language)",
          automate: "orshot webhooks create --url <https> --event <event>; orshot logs",
          anything: "orshot tools search <words>, then orshot tools run <name> (browser sign-in); orshot api get /v1/...",
          docs: "orshot docs search <words>; orshot docs <path> (live from orshot.com)",
        },
        rules: [
          "Never print, log or commit an API key; it belongs in the server env as ORSHOT_API_KEY.",
          "Renders are billed: render once to check, not in loops while testing.",
          "Exit codes: 0 ok, 2 usage, 3 sign-in, 4 plan or permission, 5 rate limited (wait retry_after), 6 network.",
        ],
        docs: ["https://orshot.com/docs.md", "https://orshot.com/llms.txt", "https://orshot.com/openapi.json"],
      };
      out.result(brief, (b) =>
        [
          "# Orshot context",
          "",
          b.product,
          "",
          "## This machine",
          b.signed_in ? (b.signed_in.error ? `Signed in, but the account read failed (${b.signed_in.error}).` : `${b.signed_in.method === "api_key" ? "API key" : "Browser sign-in"}${b.signed_in.email ? ` as ${b.signed_in.email}` : ""}; workspaces: ${b.signed_in.workspaces.map((w) => `${w.name} (${w.id})`).join(", ") || "-"}`) : `Not signed in: ${b.sign_in}`,
          "",
          "## Commands",
          ...Object.entries(b.commands).map(([k, v]) => `- ${k}: \`${v}\``),
          "",
          "## Rules",
          ...b.rules.map((r) => `- ${r}`),
          "",
          `Docs: ${b.docs.join(" · ")}`,
        ].join("\n"),
      );
    },
  },
];
