import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, mkdirSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  apiErrorOf,
  createCli,
  deepSet,
  detectStack,
  docUrls,
  EXIT,
  findCommand,
  keyValues,
  lastSseMessage,
  loopbackLogin,
  openConfig,
  parseArgs,
  referenceMarkdown,
  request,
  searchTools,
  toolArgs,
} from "./index.js";

const sink = (tty = false) => {
  const chunks = [];
  return { isTTY: tty, columns: 100, rows: 40, write: (s) => (chunks.push(String(s)), true), text: () => chunks.join("") };
};

const CMDS = [
  { name: "templates list", summary: "List", flags: { search: { type: "string", summary: "s" }, limit: { type: "number", summary: "n", default: 20 } }, run: async (ctx) => ctx.out.result({ search: ctx.flags.search ?? null, limit: ctx.flags.limit }) },
  { name: "templates get", summary: "Get", args: [{ name: "id", summary: "id", required: true }], run: async (ctx) => ctx.out.result({ id: ctx.args.id }) },
  { name: "render", summary: "Render", args: [{ name: "id", summary: "id", required: true }], flags: { modify: { type: "string", short: "m", multiple: true, summary: "m" } }, run: async (ctx) => ctx.out.result(keyValues(ctx.flags.modify)) },
];

test("finds the longest command name and keeps switches before it", () => {
  const { command, rest } = findCommand(["--json", "templates", "list", "--search", "sale"], CMDS);
  assert.equal(command.name, "templates list");
  assert.deepEqual(rest, ["--json", "--search", "sale"]);
  assert.equal(findCommand(["templates"], CMDS).command, null);
});

test("reads flags: = and space forms, short flags, repeats, numbers, --no-", () => {
  const p = parseArgs(["abc", "-m", "title=Hi", "-mprice=12", "--modify=tags=[1,2]", "--no-color"], CMDS[2]);
  assert.equal(p.args.id, "abc");
  assert.deepEqual(keyValues(p.flags.modify), { title: "Hi", price: 12, tags: [1, 2] });
  assert.equal(p.flags.noColor, true);
  assert.equal(parseArgs([], CMDS[0]).flags.limit, 20);
  assert.equal(parseArgs(["--limit", "5"], CMDS[0]).flags.limit, 5);
  assert.throws(() => parseArgs(["--limit", "x"], CMDS[0]), /takes a number/);
  assert.throws(() => parseArgs(["--nope"], CMDS[0]), /Unknown flag --nope/);
  assert.throws(() => parseArgs([], CMDS[1]), /Missing <id>/);
});

test("the runner: JSON when piped, usage errors exit 2 with JSON on stderr", async () => {
  const cli = createCli({ bin: "x", product: "X", version: "1.0.0", tagline: "t", docsUrl: "https://x.test/docs", commands: CMDS });
  const stdout = sink();
  const stderr = sink();
  assert.equal(await cli.run(["templates", "list", "--search", "sale"], { stdout, stderr, env: {} }), EXIT.ok);
  assert.deepEqual(JSON.parse(stdout.text()), { search: "sale", limit: 20 });

  const err = sink();
  assert.equal(await cli.run(["templates", "nope"], { stdout: sink(), stderr: err, env: {} }), EXIT.usage);
  const e = JSON.parse(err.text()).error;
  assert.equal(e.code, "usage");
  assert.match(e.next, /x templates list/);

  const list = sink();
  await cli.run(["commands", "--json"], { stdout: list, stderr: sink(), env: {} });
  const spec = JSON.parse(list.text());
  assert.ok(spec.commands.some((c) => c.name === "render" && c.usage === "x render <id> [flags]"));
  assert.equal(spec.exit_codes.rateLimited, 5);

  const human = sink(true);
  await cli.run(["templates", "get", "--help"], { stdout: human, stderr: sink(), env: {} });
  assert.match(human.text(), /x templates get <id>/);
});

test("API errors: Stripe-style and Orshot-style bodies, exit codes by status", () => {
  const h = new Headers({ "retry-after": "7" });
  const a = apiErrorOf(402, { error: { type: "invalid_request_error", code: "plan_required", message: "Pick a plan", docs_url: "https://d" } }, new Headers());
  assert.equal(a.code, "plan_required");
  assert.equal(a.exit, EXIT.plan);
  assert.equal(a.docsUrl, "https://d");
  const b = apiErrorOf(429, { error: "Rate limit exceeded", code: "rate_limit_exceeded", helpUrl: "https://h" }, h);
  assert.equal(b.code, "rate_limit_exceeded");
  assert.equal(b.retryAfter, 7);
  assert.equal(b.exit, EXIT.rateLimited);
  assert.match(b.next, /Wait 7 seconds/);
  assert.equal(apiErrorOf(401, { error: "invalid_token", error_description: "Expired" }, new Headers()).exit, EXIT.auth);
});

test("request retries a GET once on 429 with a short Retry-After, never a POST", async () => {
  let calls = 0;
  const fetch = async () => (++calls === 1 ? new Response("{}", { status: 429, headers: { "retry-after": "0" } }) : new Response('{"ok":true}', { status: 200 }));
  const r = await request({ url: "https://api.test/v1/x" }, { fetch, sleep: async () => {} });
  assert.deepEqual(r.data, { ok: true });
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(request({ method: "POST", url: "https://api.test/v1/x", body: {} }, { fetch, sleep: async () => {} }), (e) => e.exit === EXIT.rateLimited);
  assert.equal(calls, 1);
});

test("MCP: reads an SSE answer, finds tools, types --flags by the schema", () => {
  const sse = 'event: message\ndata: {"jsonrpc":"2.0","id":1,"result":{"tools":[]}}\n\n';
  assert.deepEqual(lastSseMessage(sse).result, { tools: [] });
  const tools = [
    { name: "orshot_render_template", title: "Render a template", description: "Renders one template." },
    { name: "orshot_get_brand_colors", title: "Brand colors", description: "Lists colors." },
  ];
  assert.equal(searchTools(tools, "brand colors")[0].name, "orshot_get_brand_colors");
  const schema = { properties: { templateId: { type: "number" }, modifications: { type: "object" }, platforms: { type: "array" }, dryRun: { type: "boolean" } } };
  assert.deepEqual(toolArgs({ "template-id": ["12"], modifications: ['{"a":1}'], platforms: ["instagram,linkedin"], "dry-run": ["true"] }, schema), {
    templateId: 12,
    modifications: { a: 1 },
    platforms: ["instagram", "linkedin"],
    dryRun: true,
  });
});

test("docs paths stay on the product's own site and map to the .md twin", () => {
  assert.deepEqual(docUrls("https://orshot.com", "quick-start"), { page: "https://orshot.com/docs/quick-start", markdown: "https://orshot.com/docs/quick-start.md" });
  assert.equal(docUrls("https://orshot.com", "/docs/api-reference#auth").markdown, "https://orshot.com/docs/api-reference.md");
  assert.equal(docUrls("https://orshot.com", "").markdown, "https://orshot.com/docs.md");
  assert.throws(() => docUrls("https://orshot.com", "https://evil.test/docs/x"), /Only orshot.com/);
});

test("the reference page lists every visible command, flag and example", () => {
  const md = referenceMarkdown({ bin: "x", commands: [...CMDS, { name: "secret", summary: "s", hidden: true, run: async () => {} }] });
  assert.match(md, /### `x templates get <id>`/);
  assert.match(md, /`--search <value>`/);
  assert.doesNotMatch(md, /secret/);
  assert.match(md, /## Flags on every command/);
});

test("deepSet builds nested bodies", () => {
  assert.deepEqual(deepSet({}, ["a.b=1", "a.c=x", "d=true"]), { a: { b: 1, c: "x" }, d: true });
});

test("config is saved 0600 per profile", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-cfg-"));
  const cfg = openConfig("x", { dir });
  cfg.update("default", { auth: { type: "oauth" }, workspace: 3 });
  cfg.update("default", { workspace: undefined });
  const again = openConfig("x", { dir });
  assert.deepEqual(again.profile("default"), { auth: { type: "oauth" } });
  if (process.platform !== "win32") assert.equal(statSync(cfg.file).mode & 0o777, 0o600);
});

test("detects a project's stack", () => {
  const dir = mkdtempSync(join(tmpdir(), "kit-stack-"));
  writeFileSync(join(dir, "package.json"), JSON.stringify({ dependencies: { next: "16", react: "19" } }));
  mkdirSync(join(dir, "app"));
  assert.equal(detectStack(dir).stack, "nextjs-app");
  const py = mkdtempSync(join(tmpdir(), "kit-py-"));
  writeFileSync(join(py, "requirements.txt"), "fastapi==0.1\n");
  assert.deepEqual([detectStack(py).language, detectStack(py).stack], ["python", "fastapi"]);
});

test("loopback sign-in: PKCE, state check, code swapped for tokens", async () => {
  let tokenBody;
  const fetch = async (url, init) => {
    if (String(url).startsWith("https://auth.test/token")) {
      tokenBody = new URLSearchParams(init.body);
      return new Response(JSON.stringify({ access_token: "at", refresh_token: "rt", expires_in: 3600 }), { status: 200 });
    }
    return globalThis.fetch(url, init);
  };
  const tokens = await loopbackLogin({
    product: "X",
    authorizeUrl: "https://auth.test/authorize",
    tokenUrl: "https://auth.test/token",
    clientId: "x-cli",
    open: false,
    fetch,
    onUrl: (url) => {
      const u = new URL(url);
      assert.equal(u.searchParams.get("code_challenge_method"), "S256");
      const cb = new URL(u.searchParams.get("redirect_uri"));
      assert.equal(cb.hostname, "127.0.0.1");
      // A wrong state is ignored; the right one finishes.
      setTimeout(async () => {
        await globalThis.fetch(`${cb}?code=c1&state=wrong`);
        await globalThis.fetch(`${cb}?code=c1&state=${u.searchParams.get("state")}`);
      }, 10);
    },
  });
  assert.equal(tokens.access_token, "at");
  assert.ok(tokens.expires_at > Date.now());
  assert.equal(tokenBody.get("code"), "c1");
  assert.equal(tokenBody.get("client_id"), "x-cli");
  assert.ok(tokenBody.get("code_verifier").length >= 43);
});

test("api post takes -d key=value fields, nested with dots", async () => {
  const { createCli, apiCommands } = await import("./index.js");
  const { runCli } = await import("./testing.js");
  let sent;
  const cli = createCli({ bin: "x", product: "X", version: "1", tagline: "", docsUrl: "", commands: apiCommands({ product: "X", call: async (_ctx, method, path, o) => ((sent = { method, path, body: o.body }), { status: 200, data: {} }) }) });
  const r = await runCli(cli, ["api", "post", "/v1/a", "-d", "style.color=red", "-d", "n=2"], { env: {} });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.deepEqual(sent.body, { style: { color: "red" }, n: 2 });
});

test("--out takes a file path or a folder", async () => {
  const { outputPaths } = await import("./files.js");
  const { mkdtempSync } = await import("node:fs");
  const { tmpdir } = await import("node:os");
  const one = [{ url: "https://cdn.example.com/a/b.png" }];
  const two = [{ url: "https://cdn.example.com/1.pdf", page: 1 }, { url: "https://cdn.example.com/2.pdf", page: 2 }];
  assert.deepEqual(outputPaths(one, "card.png", "tpl_1"), ["card.png"]);
  assert.deepEqual(outputPaths(two, "deck.pdf"), ["deck-1.pdf", "deck-2.pdf"]);
  const dir = mkdtempSync(`${tmpdir()}/cli-out-`);
  assert.deepEqual(outputPaths(one, dir, "tpl_1"), [`${dir}/tpl_1.png`]);
  assert.deepEqual(outputPaths(two, "out/", "tpl_1"), ["out/tpl_1-1.pdf", "out/tpl_1-2.pdf"]);
});
