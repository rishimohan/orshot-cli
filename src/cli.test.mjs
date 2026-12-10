import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runCli } from "@cli/kit/testing";
import { buildCli } from "./cli.js";
import { translateLegacy } from "./legacy.js";
import { renderUrls } from "./commands/resources.js";

const KEY = "os-test-key";

async function run(argv, { vars = {}, routes = {} } = {}) {
  const dir = vars.ORSHOT_CONFIG_DIR ?? mkdtempSync(join(tmpdir(), "os-cfg-"));
  const all = Object.assign(
    { ORSHOT_API_URL: "https://api.test", ORSHOT_SITE_URL: "https://site.test", ORSHOT_MCP_URL: "https://mcp.test/full", ORSHOT_CONFIG_DIR: dir, ORSHOT_LEGACY_CONFIG: join(dir, "none.json") },
    vars,
  );
  return { ...(await runCli(buildCli(all), argv, { env: all, routes })), dir };
}

const me = { data: { email: "a@b.c", workspaces: [{ id: 7, name: "Acme", slug: "acme" }], plan: { title: "Scale349", type: "paid", is_trial: false } } };
const withKey = { ORSHOT_API_KEY: KEY };

test("whoami with an API key sends it and marks the CLI as the source", async () => {
  const r = await run(["whoami"], { vars: withKey, routes: { "GET /v1/me": me } });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.equal(r.out.workspace.id, 7);
  assert.equal(r.calls[0].headers.authorization, `Bearer ${KEY}`);
  assert.equal(r.calls[0].headers["x-orshot-source-client"], "orshot-cli");
});

test("a rejected key is a sign-in error with the fix", async () => {
  const r = await run(["templates", "list"], { vars: withKey, routes: { "GET /v1/studio/templates/all": { status: 403, body: { error: "Access Forbidden: Invalid API Key" } } } });
  assert.equal(r.code, 3);
  assert.equal(r.err.error.code, "invalid_api_key");
});

test("render: Studio body, url type, source, and --out saves each page", async () => {
  const dir = mkdtempSync(join(tmpdir(), "os-out-"));
  const routes = {
    "POST /v1/studio/render": (c) => {
      assert.deepEqual(c.body, { templateId: 12, modifications: { title: "Hi", "page2@n": 3 }, response: { type: "url", format: "png", includePages: [1, 2] }, source: "orshot-cli" });
      return { data: { content: [{ page: 1, content: "https://files.test/1.png" }, { page: 2, content: "https://files.test/2.png" }], format: "png", type: "url" } };
    },
    "GET /1.png": new Response(new Uint8Array([1])),
    "GET /2.png": new Response(new Uint8Array([1, 2])),
  };
  const r = await run(["render", "12", "-m", "title=Hi", "-m", "page2@n=3", "--pages", "1,2", "--out", join(dir, "c.png")], { vars: withKey, routes });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.ok(existsSync(join(dir, "c-1.png")) && existsSync(join(dir, "c-2.png")));
});

test("a video renders as a job and the CLI polls it to the end", async () => {
  let polls = 0;
  const routes = {
    "POST /v1/studio/render": (c) => {
      assert.equal(c.body.response.mode, "async");
      return { status: 202, body: { id: 55, status: "queued", finished: false } };
    },
    "GET /v1/studio/render-jobs/55": () => (++polls < 2 ? { id: 55, status: "processing", finished: false } : { id: 55, status: "succeeded", finished: true, result: { data: { content: "https://files.test/v.mp4" } } }),
  };
  const r = await run(["render", "12", "--format", "mp4"], { vars: withKey, routes });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.equal(r.out.status, "succeeded");
  assert.equal(polls, 2);
});

test("--wait 0 hands back the job without waiting", async () => {
  const r = await run(["render", "12", "--async", "--wait", "0"], { vars: withKey, routes: { "POST /v1/studio/render": { status: 202, body: { id: 9, status: "queued", finished: false } } } });
  assert.equal(r.out.id, 9);
  assert.equal(r.calls.length, 1);
});

test("a render is never sent twice, even when the server fails", async () => {
  const r = await run(["render", "12"], { vars: withKey, routes: { "POST /v1/studio/render": { status: 502, body: { error: "bad gateway" } } } });
  assert.notEqual(r.code, 0);
  assert.equal(r.calls.filter((c) => c.key === "POST /v1/studio/render").length, 1);
});

test("library renders go to /v1/generate/images", async () => {
  const r = await run(["render", "open-graph-basic", "--library", "-m", "title=x"], { vars: withKey, routes: { "POST /v1/generate/images": (c) => ({ data: { content: "https://files.test/x.png" }, echo: c.body.templateId }) } });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.equal(r.out.echo, "open-graph-basic");
});

test("2.x commands are rewritten to the new ones", () => {
  assert.deepEqual(translateLegacy(["generate", "studio", "12", "--modification", "a=b", "-t", "base64", "-o", "x.png", "-j"]).argv, ["render", "12", "--modify", "a=b", "-o", "x.png", "--json"]);
  assert.deepEqual(translateLegacy(["generate", "library", "og", "-p", "1", "3"]).argv, ["render", "og", "--pages", "1,3", "--library"]);
  assert.deepEqual(translateLegacy(["templates", "modifications", "12", "-t", "studio"]).argv, ["templates", "fields", "12"]);
  assert.deepEqual(translateLegacy(["templates", "library"]).argv, ["library", "list"]);
  assert.equal(translateLegacy(["auth", "login", "k123"]).key, "k123");
  assert.deepEqual(translateLegacy(["auth", "login"]).argv, ["login"]);
});

test("auth login <key> (2.x) saves the key", async () => {
  const r = await run(["auth", "login", KEY], { routes: { "GET /v1/me": me } });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  const saved = JSON.parse(readFileSync(join(r.dir, "config.json"), "utf8"));
  assert.equal(saved.profiles.default.key, KEY);
});

test("a 2.x saved key is used once, and logout doesn't bring it back", async () => {
  const dir = mkdtempSync(join(tmpdir(), "os-legacy-"));
  const legacy = join(dir, "old.json");
  writeFileSync(legacy, JSON.stringify({ apiKey: "old-key", domain: "https://api.orshot.com" }));
  const vars = { ORSHOT_CONFIG_DIR: dir, ORSHOT_LEGACY_CONFIG: legacy };
  const first = await run(["whoami"], { vars, routes: { "GET /v1/me": me } });
  assert.equal(first.code, 0, JSON.stringify(first.err));
  assert.equal(first.calls[0].headers.authorization, "Bearer old-key");
  await run(["logout"], { vars });
  const after = await run(["whoami"], { vars, routes: { "GET /v1/me": me } });
  assert.equal(after.err.error.code, "not_signed_in");
});

test("a browser sign-in sends the chosen workspace", async () => {
  const dir = mkdtempSync(join(tmpdir(), "os-oauth-"));
  writeFileSync(join(dir, "config.json"), JSON.stringify({ current: "default", profiles: { default: { workspace: 9, oauth: { access_token: "ost_x", refresh_token: "r", expires_at: Date.now() + 3_600_000, workspace_ids: [7, 9] } } } }));
  const routes = { "GET /v1/studio/templates/all": (c) => ({ data: [], ws: c.headers["x-workspace-id"] }) };
  assert.equal((await run(["templates", "list", "--workspace", "7"], { vars: { ORSHOT_CONFIG_DIR: dir }, routes })).out.ws, "7");
  assert.equal((await run(["templates", "list"], { vars: { ORSHOT_CONFIG_DIR: dir }, routes })).out.ws, "9");
});

test("tools need a browser sign-in", async () => {
  const r = await run(["tools", "list"], { vars: withKey });
  assert.equal(r.code, 3);
  assert.equal(r.err.error.code, "login_required");
});

test("init writes a typed render function with the template's live fields", async () => {
  const app = mkdtempSync(join(tmpdir(), "os-app-"));
  writeFileSync(join(app, "package.json"), JSON.stringify({ dependencies: { next: "16", typescript: "5" } }));
  mkdirSync(join(app, "src", "app"), { recursive: true });
  const routes = {
    "GET /v1/studio/template/modifications": { data: [{ id: "title", type: "text", example: "Hello" }, { id: "photo", type: "image" }] },
    "GET /v1/studio/templates/12": { name: "Card" },
  };
  const r = await run(["init", "--template", "12", "--dir", app, "--name", "render-card"], { vars: withKey, routes });
  assert.equal(r.code, 0, JSON.stringify(r.err));
  assert.equal(r.out.file.path, "src/lib/orshot.ts");
  const code = readFileSync(join(app, "src/lib/orshot.ts"), "utf8");
  assert.match(code, /export async function renderCard\(/);
  assert.match(code, /"title"\?: string/);
  assert.match(code, /templateId: 12/);
  assert.ok(!code.includes(KEY));
});

test("renderUrls reads every answer shape", () => {
  assert.deepEqual(renderUrls({ data: { content: "https://a/1.png" } }).map((u) => u.url), ["https://a/1.png"]);
  assert.deepEqual(renderUrls({ data: { content: "data:image/png;base64,xx" } }), []);
  assert.equal(renderUrls({ data: [{ page: 1, content: "https://a/1" }, { page: 2, content: "https://a/2" }] }).length, 2);
});

// The docs page lives in the product site, in lino only (not in the public repo).
const { PAGE: DOCS_PAGE } = await import("./reference.js");
test("the docs page's Commands section matches the CLI (pnpm --filter <cli> reference)", { skip: !existsSync(DOCS_PAGE) }, async () => {
  const { readFileSync: read } = await import("node:fs");
  const { PAGE, referencePage } = await import("./reference.js");
  const current = read(PAGE, "utf8");
  assert.equal(current, referencePage(current), "Run the CLI's reference script to update the docs page.");
});
