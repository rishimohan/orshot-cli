// Templates, renders, logs and webhooks over the REST API. Every command
// works with an API key or a browser sign-in; the answers are the API's JSON.

import { writeFileSync } from "node:fs";
import { CliError, EXIT, keyValues, openBrowser, parseJson, request, saveFiles, table } from "@cli/kit";
import { SOURCE, WORKSPACE_FLAG } from "../client.js";

const enc = encodeURIComponent;
const VIDEO = new Set(["mp4", "webm", "mov", "mkv", "gif"]);
const rows = (r) => (Array.isArray(r?.data) ? r.data : Array.isArray(r) ? r : []);
const usage = (message, next) => new CliError(message, { code: "usage", exit: EXIT.usage, next });
const studioId = (id) => {
  if (!/^\d+$/.test(String(id))) throw usage(`"${id}" isn't a Studio template id (a number)`, "Find ids with `orshot templates list`; library templates use `orshot library` and `orshot render --library`.");
  return String(id);
};

/** Every file a render answer points at: one URL, a list of pages, or extra sizes. */
export function renderUrls(result) {
  const d = result?.data ?? result;
  const urls = [];
  const add = (v, page) => {
    if (typeof v === "string" && /^https?:\/\//.test(v)) urls.push({ url: v, page });
  };
  if (typeof d?.content === "string") add(d.content, 1);
  else if (Array.isArray(d?.content)) d.content.forEach((c, i) => add(c?.content ?? c?.url ?? c, c?.page ?? i + 1));
  else if (Array.isArray(d)) d.forEach((c, i) => add(c?.content ?? c?.url, c?.page ?? i + 1));
  for (const s of d?.extraSizes ?? d?.sizes ?? []) add(s?.content ?? s?.url, s?.size ?? s?.name);
  return urls;
}

async function save(result, out, fetch, name) {
  const urls = renderUrls(result);
  if (!urls.length) throw new CliError("The render answered without a file URL to save", { code: "no_file", details: result });
  return saveFiles(urls, out, { fetch, name });
}

const savedView = (r, c) => r.saved.map((f) => `${c.green("✓")} Saved ${f.file} (${Math.round(f.bytes / 1024)} KB)`).join("\n");

/** Polls an async job until it finishes or the wait runs out. */
async function waitForJob(os, job, waitS, out) {
  const started = Date.now();
  let j = job;
  let shown = false;
  while (!j.finished && (Date.now() - started) / 1000 < waitS) {
    if (!shown && out.tty) {
      out.notice(`Rendering (job ${j.id})...`);
      shown = true;
    }
    await new Promise((r) => setTimeout(r, 3000));
    j = (await os.api("GET", `/v1/studio/render-jobs/${enc(j.id)}`)).data;
  }
  return j;
}

const T = "Templates";
const templateCommands = [
  {
    name: "templates list",
    group: T,
    summary: "List your Studio templates",
    flags: {
      search: { type: "string", short: "s", summary: "Filter by name", placeholder: "text" },
      tags: { type: "string", summary: "Only templates with all these tags (comma-separated)", placeholder: "a,b" },
      page: { type: "number", summary: "Page number", default: 1, placeholder: "n" },
      limit: { type: "number", short: "l", summary: "Per page (max 40)", default: 20, placeholder: "n" },
      ...WORKSPACE_FLAG,
    },
    examples: ["templates list", "templates list --search invoice --json"],
    run: async ({ flags, out, os }) => {
      const { data } = await os.api("GET", "/v1/studio/templates/all", { query: { page: flags.page, limit: flags.limit, search: flags.search, tags: flags.tags } });
      out.result(data, (r, c) => `${table(rows(r).map((t) => ({ id: t.id, name: t.name, size: t.canvas_width ? `${t.canvas_width}x${t.canvas_height}` : "", tags: (t.tags ?? []).join(","), updated: String(t.updated_at ?? "").slice(0, 10) })), ["id", "name", "size", "tags", "updated"])}${r?.totalPages > r?.page ? c.dim(`\nPage ${r.page} of ${r.totalPages}: --page ${r.page + 1}`) : ""}`);
    },
  },
  {
    name: "templates get",
    group: T,
    summary: "Show one Studio template",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, out, os }) => out.result((await os.api("GET", `/v1/studio/templates/${studioId(args.template)}`)).data),
  },
  {
    name: "templates fields",
    group: T,
    summary: "The values a render can change (the keys for -m key=value)",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: WORKSPACE_FLAG,
    examples: ["templates fields 1234"],
    run: async ({ args, out, os }) => {
      const { data } = await os.api("GET", "/v1/studio/template/modifications", { query: { templateId: studioId(args.template) } });
      out.result(data, (r) => table(rows(r).map((m) => ({ key: m.id ?? m.key, type: m.type ?? "", example: String(m.example ?? m.default ?? m.value ?? "").slice(0, 50), description: m.description ?? "" })), ["key", "type", "example", "description"]));
    },
  },
  {
    name: "templates duplicate",
    group: T,
    summary: "Copy a Studio template",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: { name: { type: "string", summary: "The copy's name", placeholder: "name" }, ...WORKSPACE_FLAG },
    run: async ({ args, flags, out, os }) => out.result((await os.api("POST", `/v1/studio/templates/${studioId(args.template)}/duplicate`, { body: flags.name ? { name: flags.name } : {} })).data),
  },
  {
    name: "templates delete",
    group: T,
    summary: "Delete a Studio template",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, flags, out, os }) => {
      if (!flags.yes) throw new CliError(`Deleting template ${args.template} can't be undone from the CLI`, { code: "confirmation_required", exit: EXIT.usage, next: "Add --yes to delete it." });
      out.result((await os.api("DELETE", `/v1/studio/templates/${studioId(args.template)}/delete`)).data);
    },
  },
  {
    name: "templates open",
    group: T,
    summary: "Open a template in Orshot Studio in your browser",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, out, os }) => {
      const { data } = await os.api("GET", "/v1/me");
      const wss = data?.data?.workspaces ?? [];
      const ws = os.need().type === "key" ? wss[0] : wss.find((w) => String(w.id) === String(os.workspace())) ?? wss[0];
      const url = `${os.urls.site}/${ws?.slug ?? ""}/templates/studio/${studioId(args.template)}`;
      const opened = out.tty ? openBrowser(url) : false;
      out.result({ url, opened }, (r) => (r.opened ? `Opened ${r.url}` : r.url));
    },
  },
  {
    name: "library list",
    group: T,
    summary: "List the ready-made library templates (render with --library)",
    flags: WORKSPACE_FLAG,
    run: async ({ out, os }) => out.result((await os.api("GET", "/v1/templates")).data, (r) => table(rows(r).map((t) => ({ id: t.id ?? t.template_id, name: t.name ?? t.title ?? "" })), ["id", "name"])),
  },
  {
    name: "library fields",
    group: T,
    summary: "The values a library template takes",
    args: [{ name: "template", summary: "The library template id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, out, os }) => out.result((await os.api("GET", "/v1/templates/modifications", { query: { template_id: args.template } })).data),
  },
];

const R = "Render";
const renderCommands = [
  {
    name: "render",
    group: R,
    summary: "Render a template to an image, PDF or video",
    description:
      "Renders a Studio template (or a library template with --library) with your values. Find the keys with `orshot templates fields <id>`. Prints the file URL; --out saves the file. Videos and --async run as a job: the CLI waits up to --wait seconds, then prints the job to check with `orshot renders get <job>`. A render is never retried by the CLI, so it is never billed twice.",
    args: [{ name: "template", summary: "The template id", required: true }],
    flags: {
      modify: { type: "string", short: "m", multiple: true, summary: "A value to change: key=value (repeatable; page2@key for page 2; key=@file reads a file)", placeholder: "key=value" },
      format: { type: "string", short: "f", summary: "png, jpg, webp, avif, pdf, mp4, webm, mov, mkv, gif", default: "png", placeholder: "format" },
      out: { type: "string", short: "o", summary: "Save the file to this path or folder", placeholder: "path" },
      size: { type: "string", summary: "Another size: a preset (instagram-story) or WIDTHxHEIGHT", placeholder: "size" },
      scale: { type: "number", summary: "Scale, e.g. 2", placeholder: "n" },
      quality: { type: "number", summary: "Quality 1-100 (jpg, webp, avif, video)", placeholder: "n" },
      pages: { type: "string", summary: "Only these pages, e.g. 1,3", placeholder: "list" },
      lang: { type: "string", summary: "The text's language tag, e.g. ja", placeholder: "tag" },
      async: { type: "boolean", summary: "Start a job and print it (videos always run as a job)" },
      wait: { type: "number", summary: "Seconds to wait for a job (0 returns the job at once)", default: 300, placeholder: "s" },
      webhook: { type: "string", summary: "A URL Orshot calls when the job finishes", placeholder: "url" },
      library: { type: "boolean", summary: "Render a library template (id from `orshot library list`)" },
      body: { type: "string", summary: "Extra request fields as JSON or @file (pdfOptions, videoOptions, publish, ...)", placeholder: "json" },
      ...WORKSPACE_FLAG,
    },
    examples: ["render 1234 -m title='Summer sale' -m price=29 --out card.png", "render 1234 --format mp4 --out promo.mp4", "render 1234 --format pdf --body '{\"pdfOptions\":{\"dpi\":300}}' --json"],
    run: async ({ args, flags, out, os, fetch, readFile }) => {
      const modifications = keyValues(flags.modify, readFile);
      const format = String(flags.format ?? "png").toLowerCase();
      const extra = flags.body ? parseJson(flags.body.startsWith("@") ? readFile(flags.body.slice(1)) : flags.body, "--body") : {};

      if (flags.library) {
        const { data } = await os.api("POST", "/v1/generate/images", { body: { templateId: args.template, modifications, response: { type: "url", format }, source: SOURCE, ...extra }, timeoutMs: 300_000 });
        if (flags.out) return out.result({ ...data, saved: await save(data, flags.out, fetch, String(args.template)) }, savedView);
        return out.result(data, (r) => renderUrls(r).map((u) => u.url).join("\n") || JSON.stringify(r, null, 2));
      }

      const asJob = flags.async || VIDEO.has(format) || Boolean(flags.webhook);
      const response = { type: "url", format, ...(asJob ? { mode: "async" } : {}) };
      if (flags.size) response.size = flags.size;
      if (flags.scale != null) response.scale = flags.scale;
      if (flags.quality != null) response.quality = flags.quality;
      if (flags.pages) response.includePages = flags.pages.split(",").map((p) => Number(p.trim()));
      const body = { templateId: Number(studioId(args.template)), modifications, ...extra, response: { ...response, ...(extra.response ?? {}) }, source: SOURCE };
      if (flags.lang) body.lang = flags.lang;
      if (flags.webhook) body.webhook_url = flags.webhook;

      const { data } = await os.api("POST", "/v1/studio/render", { body, timeoutMs: 300_000 });
      if (!asJob) {
        if (flags.out) return out.result({ ...data, saved: await save(data, flags.out, fetch, `template-${studioId(args.template)}`) }, savedView);
        return out.result(data, (r) => renderUrls(r).map((u) => u.url).join("\n") || JSON.stringify(r, null, 2));
      }
      const job = await waitForJob(os, data, Math.max(0, flags.wait ?? 300), out);
      if (job.status === "failed") throw new CliError(job.error ?? "The render failed", { code: job.error_code ?? "render_failed", details: job });
      if (!job.finished) return out.result(job, (j) => `Job ${j.id} is ${j.status}. Check it: orshot renders get ${j.id}${flags.out ? ` --out ${flags.out}` : ""}`);
      if (flags.out) return out.result({ ...job, saved: await save(job.result, flags.out, fetch, `template-${studioId(args.template)}`) }, savedView);
      out.result(job, (j) => renderUrls(j.result).map((u) => u.url).join("\n") || j.status);
    },
  },
  {
    name: "renders list",
    group: R,
    summary: "List async render jobs",
    flags: { status: { type: "string", summary: "queued, processing, succeeded, failed or canceled", placeholder: "status" }, limit: { type: "number", summary: "How many", default: 20, placeholder: "n" }, ...WORKSPACE_FLAG },
    run: async ({ flags, out, os }) => {
      const { data } = await os.api("GET", "/v1/studio/render-jobs", { query: { status: flags.status, limit: flags.limit } });
      out.result(data, (r) => table(rows(r), ["id", "status", "template_id", "created_at"]));
    },
  },
  {
    name: "renders get",
    group: R,
    summary: "Show one render job (and save its file with --out)",
    args: [{ name: "job", summary: "The job id", required: true }],
    flags: { out: { type: "string", short: "o", summary: "Save the file to this path or folder", placeholder: "path" }, ...WORKSPACE_FLAG },
    run: async ({ args, flags, out, os, fetch }) => {
      const { data } = await os.api("GET", `/v1/studio/render-jobs/${enc(args.job)}`);
      if (flags.out && data?.status === "succeeded") return out.result({ ...data, saved: await save(data.result, flags.out, fetch, `job-${args.job}`) }, savedView);
      out.result(data);
    },
  },
  {
    name: "renders cancel",
    group: R,
    summary: "Cancel a queued or running job",
    args: [{ name: "job", summary: "The job id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, out, os }) => out.result((await os.api("POST", `/v1/studio/render-jobs/${enc(args.job)}/cancel`)).data),
  },
  {
    name: "logs",
    group: R,
    summary: "Recent renders and API calls, newest first",
    flags: {
      limit: { type: "number", short: "l", summary: "How many (1-50)", default: 20, placeholder: "n" },
      cursor: { type: "string", summary: "next_cursor from the last page", placeholder: "cursor" },
      status: { type: "string", summary: "200 or error", placeholder: "status" },
      source: { type: "string", summary: "api, signed-url, orshot-webhook, ...", placeholder: "source" },
      template: { type: "string", summary: "Only this template", placeholder: "id" },
      format: { type: "string", summary: "Only this format", placeholder: "format" },
      ...WORKSPACE_FLAG,
    },
    run: async ({ flags, out, os }) => {
      const { data } = await os.api("GET", "/v1/workspace/logs", { query: { limit: flags.limit, cursor: flags.cursor, status: flags.status, source: flags.source, template_id: flags.template, format: flags.format } });
      out.result(data, (r, c) => `${table(rows(r), ["created_at", "status", "template_id", "format", "source"])}${r?.next_cursor ? c.dim(`\nMore: --cursor ${r.next_cursor}`) : ""}`);
    },
  },
];

const W = "Webhooks";
const webhookCommands = [
  {
    name: "webhooks list",
    group: W,
    summary: "List the workspace's webhook endpoints",
    flags: WORKSPACE_FLAG,
    run: async ({ out, os }) => out.result((await os.api("GET", "/v1/webhooks")).data, (r) => table(rows(r), ["id", "url", "events", "is_active"])),
  },
  {
    name: "webhooks create",
    group: W,
    summary: "Add a webhook endpoint (prints its signing secret once)",
    flags: { url: { type: "string", summary: "Your endpoint's https URL", placeholder: "url" }, event: { type: "string", multiple: true, summary: "An event to send (repeatable)", placeholder: "event" }, description: { type: "string", summary: "A note for the dashboard", placeholder: "text" }, ...WORKSPACE_FLAG },
    run: async ({ flags, out, os }) => {
      if (!flags.url || !flags.event?.length) throw usage("--url and at least one --event are required", "See the events: orshot docs search webhook events");
      out.result((await os.api("POST", "/v1/webhooks", { body: { url: flags.url, events: flags.event, ...(flags.description ? { description: flags.description } : {}) } })).data);
    },
  },
  {
    name: "webhooks test",
    group: W,
    summary: "Send a webhook.test event to an endpoint now",
    args: [{ name: "webhook", summary: "The endpoint id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, out, os }) => out.result((await os.api("POST", `/v1/webhooks/${enc(args.webhook)}/test`)).data),
  },
  {
    name: "webhooks deliveries",
    group: W,
    summary: "Recent deliveries to an endpoint",
    args: [{ name: "webhook", summary: "The endpoint id", required: true }],
    flags: { limit: { type: "number", summary: "How many (max 100)", default: 20, placeholder: "n" }, status: { type: "string", summary: "Only this status", placeholder: "status" }, ...WORKSPACE_FLAG },
    run: async ({ args, flags, out, os }) => out.result((await os.api("GET", `/v1/webhooks/${enc(args.webhook)}/deliveries`, { query: { limit: flags.limit, status: flags.status } })).data),
  },
  {
    name: "webhooks delete",
    group: W,
    summary: "Delete a webhook endpoint",
    args: [{ name: "webhook", summary: "The endpoint id", required: true }],
    flags: WORKSPACE_FLAG,
    run: async ({ args, flags, out, os }) => {
      if (!flags.yes) throw new CliError(`Deleting webhook ${args.webhook} stops its events`, { code: "confirmation_required", exit: EXIT.usage, next: "Add --yes to delete it." });
      out.result((await os.api("DELETE", `/v1/webhooks/${enc(args.webhook)}`)).data ?? { deleted: true });
    },
  },
];

export const resourceCommands = [...templateCommands, ...renderCommands, ...webhookCommands];
