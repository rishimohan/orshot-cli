// The Orshot CLI: its commands on the shared kit (@cli/kit).

import { agentSetupCommand, apiCommands, createCli, docsCommands, request, toolsCommands } from "@cli/kit";
import { VERSION, orshotContext, urls } from "./client.js";
import { accountCommands } from "./commands/account.js";
import { integrateCommands } from "./commands/integrate.js";
import { resourceCommands } from "./commands/resources.js";
import { migrateLegacyConfig, translateLegacy } from "./legacy.js";

/** Orshot's docs search: the site's own search (docs, API reference, help), live. */
export async function searchOrshotDocs(site, query, { fetch } = {}) {
  const { data } = await request({ url: `${site}/api/docs/search`, query: { q: query }, timeoutMs: 20_000 }, { fetch });
  return (Array.isArray(data) ? data : []).map((h) => {
    const [title, section] = String(h.title ?? "").split(" › ");
    return { title, section, url: h.url, description: h.description, api: h.surface === "API" || String(h.url ?? "").startsWith("/docs/api-reference") };
  });
}

export function buildCli(env = process.env) {
  const u = urls(env);
  const commands = [
    ...integrateCommands,
    ...accountCommands,
    ...resourceCommands,
    ...toolsCommands({ product: "Orshot", mcp: (ctx) => ctx.os.mcp() }),
    ...apiCommands({
      product: "Orshot",
      example: "api {method} /v1/studio/templates/all",
      call: async (ctx, method, path, o) => {
        const p = path.startsWith("/") ? path : `/${path}`;
        const res = await ctx.os.api(method, p.startsWith("/v1") ? p : `/v1${p}`, { query: o.query, body: o.body, headers: o.headers });
        return { status: res.status, data: res.data };
      },
    }),
    ...docsCommands({ site: u.site, product: "Orshot", search: (q, o) => searchOrshotDocs(u.site, q, o) }),
    agentSetupCommand({ product: "Orshot", server: "orshot", mcpUrl: u.mcp, skillsRepo: "orshot-hq/orshot-agent-skills" }),
  ];
  const cli = createCli({
    bin: "orshot",
    product: "Orshot",
    version: VERSION,
    tagline: "generate images, PDFs and videos from your templates with the Orshot API",
    docsUrl: `${u.site}/docs/cli`,
    footer: "Sign in: set ORSHOT_API_KEY (agents, CI) or run `orshot login` (browser).",
    commands,
    context: (base) => {
      const ctx = orshotContext(base);
      migrateLegacyConfig(ctx.os.config, base.env);
      // The saved profile may have just been filled from 2.x's config.
      Object.assign(ctx.os.profile, ctx.os.config.profile(ctx.os.profileName));
      return { ...ctx, legacyKey: base.legacyKey };
    },
  });
  return {
    ...cli,
    /** 2.x commands still run: rewritten to the new ones, with a note on stderr for people. */
    run: async (argv, io = {}) => {
      const t = translateLegacy(argv);
      const stderr = io.stderr ?? process.stderr;
      if (t.legacy && stderr.isTTY) stderr.write(`Note: \`orshot ${t.legacy.split(" → ")[0]}\` is now \`orshot ${t.legacy.split(" → ")[1]}\`.\n`);
      return cli.run(t.argv, { ...io, context: { ...(io.context ?? {}), legacyKey: t.key } });
    },
  };
}
