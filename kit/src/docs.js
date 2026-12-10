// Docs read live from the product's site on every call: each page's markdown
// twin (/docs/<path>.md), the site's own search, its markdown index. Nothing
// is bundled, so the CLI never answers from an old copy.

import { CliError, EXIT } from "./errors.js";
import { request } from "./http.js";
import { renderMarkdown } from "./markdown.js";

/**
 * @typedef {{ title: string, url: string, description?: string, section?: string, api?: boolean }} DocHit
 * @typedef {{ site: string, product: string, search: (query: string, o: { fetch?: typeof fetch }) => Promise<DocHit[]> }} DocsSource
 */

/** "/docs/quick-start#auth", "quick-start" or a full URL → the page's https URL and its .md twin. */
export function docUrls(site, path) {
  let u;
  if (/^https?:\/\//.test(path)) u = new URL(path);
  else {
    const clean = String(path ?? "")
      .trim()
      .replace(/^\/+/, "")
      .replace(/^docs\/?/, "")
      .replace(/\.md$/, "");
    u = new URL(`/docs${clean ? `/${clean}` : ""}`, site);
  }
  if (u.origin !== new URL(site).origin) throw new CliError(`Only ${new URL(site).host} docs can be read here`, { code: "usage", exit: EXIT.usage });
  u.hash = "";
  const page = u.toString().replace(/\.md$/, "");
  return { page, markdown: page === `${new URL(site).origin}/docs` ? `${new URL(site).origin}/docs.md` : `${page}.md` };
}

/** One page's markdown, fetched now. */
export async function fetchDoc(site, path, { fetch } = {}) {
  const { page, markdown } = docUrls(site, path);
  const res = await request({ url: markdown, headers: { accept: "text/markdown, text/plain;q=0.9" }, timeoutMs: 20_000 }, { fetch }).catch((e) => {
    if (e.status === 404) throw new CliError(`No docs page at ${page}`, { code: "doc_not_found", next: `Search instead: docs search "${String(path).replace(/[-/]/g, " ").trim()}"` });
    throw e;
  });
  return { url: page, markdown: res.text ?? "" };
}

/** Commands: `docs [path]`, `docs search <query>`, `docs api <query>`. */
export function docsCommands(/** @type {DocsSource} */ source) {
  const pageCmd = {
    name: "docs",
    group: "Docs",
    summary: `Read ${source.product} docs in the terminal, live from ${new URL(source.site).host}`,
    description: `Prints a docs page as markdown, fetched from ${new URL(source.site).host} on every call. With no path, prints the docs index. Paths are what follows /docs/ in a page's URL.`,
    args: [{ name: "path", summary: "The page, e.g. quick-start or api-reference (a full docs URL works too)" }],
    flags: { pager: { type: "boolean", default: true, summary: "Page long output (--no-pager prints it all)" } },
    examples: [`docs`, `docs quick-start`, `docs search webhooks`],
    auth: false,
    run: async ({ args, flags, out, fetch }) => {
      const doc = await fetchDoc(source.site, args.path ?? "", { fetch });
      if (out.json && flags.json) return out.result(doc);
      if (out.tty && !out.json) return out.page(renderMarkdown(doc.markdown, out.c), { pager: flags.pager });
      out.write(doc.markdown);
    },
  };
  const search = (api) => ({
    name: api ? "docs api" : "docs search",
    group: "Docs",
    summary: api ? `Find an API endpoint's reference page` : `Search ${source.product} docs`,
    description: api
      ? `Searches the API reference only, live. Then read a hit with \`docs <path>\`.`
      : `Searches every docs page, live, and lists the best matches with their paths. Read one with \`docs <path>\`.`,
    args: [{ name: "query", summary: api ? "An endpoint, path or operation (render, /v1/templates, webhooks)" : "What you're looking for", required: true, variadic: true }],
    flags: { limit: { type: "number", default: 8, summary: "How many results" }, read: { type: "boolean", summary: "Print the best match's page too" } },
    examples: api ? [`docs api render`, `docs api /v1/templates`] : [`docs search async renders`, `docs search webhooks --read`],
    auth: false,
    run: async ({ args, flags, out, fetch }) => {
      const query = args.query.join(" ");
      let hits = await source.search(query, { fetch });
      if (api) hits = hits.filter((h) => h.api);
      hits = hits.slice(0, flags.limit);
      const rows = hits.map((h) => ({ title: h.title, path: pathOf(h.url), url: absolute(source.site, h.url), ...(h.section ? { section: h.section } : {}), ...(h.description ? { description: h.description } : {}) }));
      if (flags.read && rows[0]) {
        const doc = await fetchDoc(source.site, rows[0].url, { fetch });
        if (out.json) return out.result({ results: rows, page: doc });
        return out.page(`${renderMarkdown(doc.markdown, out.c)}\n`);
      }
      if (!rows.length) throw new CliError(`No ${api ? "API reference" : "docs"} pages match "${query}"`, { code: "no_results", next: api ? `Try \`docs search ${query}\`.` : "Try fewer or other words." });
      out.result(rows, (r, c) => r.map((h) => `${c.bold(h.title)}${h.section ? c.dim(` › ${h.section}`) : ""}\n  ${c.cyan(h.path)}${h.description ? `\n  ${c.dim(h.description.slice(0, 140))}` : ""}`).join("\n\n"));
    },
  });
  return [pageCmd, search(false), search(true)];
}

const absolute = (site, url) => new URL(url, site).toString();
const pathOf = (url) =>
  new URL(url, "https://x")
    .pathname.replace(/^\/docs\/?/, "")
    .replace(/\.md$/, "") + (new URL(url, "https://x").hash || "");
