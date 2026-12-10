// HTTP for the CLIs: JSON in and out, a timeout, a clear error for every
// failure, and a short wait-and-retry on 429 for reads only (a retried render
// would start, and bill, a second render).

import { CliError, EXIT, exitForStatus } from "./errors.js";

/**
 * @typedef {{ method?: string, url: string, query?: Record<string, any>, headers?: Record<string, string>, body?: any, form?: Record<string, string>, raw?: boolean, timeoutMs?: number, retries?: number }} RequestOptions
 * @typedef {{ status: number, headers: Headers, data: any, text?: string, bytes?: Buffer }} HttpResponse
 */

/** The URL with its query, leaving out undefined and null. */
export function withQuery(url, query) {
  if (!query) return url;
  const u = new URL(url);
  for (const [k, v] of Object.entries(query)) {
    if (v === undefined || v === null || v === "") continue;
    if (Array.isArray(v)) v.forEach((x) => u.searchParams.append(k, String(x)));
    else u.searchParams.set(k, String(v));
  }
  return u.toString();
}

/** Seconds from a Retry-After header (seconds or a date), or null. */
export function retryAfterOf(headers) {
  const raw = headers.get("retry-after");
  if (!raw) return null;
  const n = Number(raw);
  if (Number.isFinite(n)) return Math.max(0, Math.ceil(n));
  const at = Date.parse(raw);
  return Number.isFinite(at) ? Math.max(0, Math.ceil((at - Date.now()) / 1000)) : null;
}

/**
 * The error in an API's answer, read the way most APIs write it: Stripe's
 * { error: { code, message, docs_url } }, or { error: "...", code, helpUrl, message }.
 */
export function apiErrorOf(status, data, headers) {
  const e = data && typeof data === "object" ? data : {};
  const inner = e.error && typeof e.error === "object" ? e.error : null;
  const code = inner?.code ?? e.code ?? (typeof e.error === "string" && /^[a-z0-9_-]+$/.test(e.error) ? e.error : null) ?? `http_${status}`;
  const message =
    inner?.message ??
    e.message ??
    e.error_description ??
    (typeof e.error === "string" ? e.error : null) ??
    (status === 404 ? "Not found" : status >= 500 ? "The service had a problem; try again" : `Request failed (${status})`);
  const docsUrl = inner?.docs_url ?? e.docs_url ?? e.helpUrl ?? undefined;
  const retryAfter = status === 429 ? (retryAfterOf(headers) ?? e.info?.resetIn ?? undefined) : undefined;
  const next = status === 429 ? `Wait ${retryAfter ?? "a few"} seconds, then try again.` : (inner?.next ?? e.next ?? undefined);
  return new CliError(String(message), { code: String(code), exit: exitForStatus(status), status, docsUrl, retryAfter, next, details: inner?.param ? { param: inner.param } : undefined });
}

/**
 * One request.
 * @param {RequestOptions} o
 * @param {{ fetch?: typeof fetch, sleep?: (ms: number) => Promise<void> }} [deps]
 * @returns {Promise<HttpResponse>}
 */
export async function request(o, deps = {}) {
  const doFetch = deps.fetch ?? globalThis.fetch;
  const sleep = deps.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const method = (o.method ?? "GET").toUpperCase();
  const url = withQuery(o.url, o.query);
  const headers = { accept: "application/json", ...(o.headers ?? {}) };
  let body;
  if (o.form) {
    headers["content-type"] = "application/x-www-form-urlencoded";
    body = new URLSearchParams(o.form).toString();
  } else if (o.body !== undefined) {
    headers["content-type"] ??= "application/json";
    body = typeof o.body === "string" || o.body instanceof Uint8Array ? o.body : JSON.stringify(o.body);
  }
  const readOnly = method === "GET" || method === "HEAD";
  let retries = o.retries ?? (readOnly ? 2 : 0);
  for (;;) {
    let res;
    try {
      res = await doFetch(url, { method, headers, body, signal: AbortSignal.timeout(o.timeoutMs ?? 60_000), cache: "no-store" });
    } catch (error) {
      if (error?.name === "TimeoutError") throw new CliError(`${new URL(url).host} took too long to answer`, { code: "timeout", exit: EXIT.network });
      throw new CliError(`Can't reach ${new URL(url).host} (${error?.cause?.code ?? error?.message ?? "network error"})`, { code: "network", exit: EXIT.network, next: "Check your connection, then try again." });
    }
    if (res.status === 429 && retries > 0) {
      const wait = retryAfterOf(res.headers);
      if (wait != null && wait <= 10) {
        retries--;
        await sleep(wait * 1000);
        continue;
      }
    }
    if (res.status >= 502 && res.status <= 504 && readOnly && retries > 0) {
      retries--;
      await sleep(1000);
      continue;
    }
    if (o.raw && res.ok) {
      const bytes = Buffer.from(await res.arrayBuffer());
      return { status: res.status, headers: res.headers, data: null, bytes };
    }
    const text = await res.text();
    let data = null;
    if (text) {
      try {
        data = JSON.parse(text);
      } catch {
        data = null;
      }
    }
    if (!res.ok) throw apiErrorOf(res.status, data ?? { message: text.slice(0, 300) || undefined }, res.headers);
    return { status: res.status, headers: res.headers, data, text };
  }
}
