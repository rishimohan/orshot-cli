// Sign-in for people: OAuth 2.1 with PKCE through a page on this machine
// (RFC 8252 loopback: http://127.0.0.1:<any port>/callback), or the device
// flow (RFC 8628) for machines with no browser. Agents and CI use an API key
// from the environment instead and never come here.

import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import { CliError, EXIT } from "./errors.js";
import { request } from "./http.js";

const b64url = (buf) => buf.toString("base64url");

export function pkcePair() {
  const verifier = b64url(randomBytes(32));
  return { verifier, challenge: b64url(createHash("sha256").update(verifier).digest()) };
}

/** Opens a URL in the default browser; false when there is none to open. */
export function openBrowser(url, { platform = process.platform, env = process.env } = {}) {
  if (env.CI || env.SSH_CONNECTION || (platform === "linux" && !env.DISPLAY && !env.WAYLAND_DISPLAY)) return false;
  const [cmd, args] = platform === "darwin" ? ["open", [url]] : platform === "win32" ? ["cmd", ["/c", "start", "", url.replace(/&/g, "^&")]] : ["xdg-open", [url]];
  try {
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const PAGE = (title, body) =>
  `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font:16px system-ui;display:grid;place-items:center;height:90vh;color:#222"><div style="text-align:center"><h1 style="font-size:22px">${title}</h1><p>${body}</p></div>`;

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[ch]);

/**
 * Signs in through the browser and answers the token response.
 * @param {{ product: string, authorizeUrl: string, tokenUrl: string, clientId: string, scope?: string, params?: Record<string, string>, open?: boolean, timeoutMs?: number, onUrl?: (url: string, opened: boolean) => void, fetch?: typeof fetch }} o
 */
export async function loopbackLogin(o) {
  const { verifier, challenge } = pkcePair();
  const state = b64url(randomBytes(16));
  let finish;
  const done = new Promise((resolve, reject) => (finish = { resolve, reject }));
  const server = createServer((req, res) => {
    const u = new URL(req.url ?? "/", "http://127.0.0.1");
    if (u.pathname !== "/callback") {
      res.writeHead(404).end();
      return;
    }
    const err = u.searchParams.get("error");
    if (err) {
      res.writeHead(400, { "content-type": "text/html" }).end(PAGE("Sign-in stopped", `${esc(u.searchParams.get("error_description") ?? err)}. You can close this tab.`));
      finish.reject(new CliError(err === "access_denied" ? "Sign-in was cancelled" : `Sign-in failed: ${u.searchParams.get("error_description") ?? err}`, { code: err, exit: EXIT.auth }));
      return;
    }
    if (u.searchParams.get("state") !== state || !u.searchParams.get("code")) {
      res.writeHead(400, { "content-type": "text/html" }).end(PAGE("Sign-in failed", "This answer doesn't match the sign-in this terminal started."));
      return;
    }
    res.writeHead(200, { "content-type": "text/html" }).end(PAGE(`Signed in to ${esc(o.product)}`, "You can close this tab and go back to your terminal."));
    finish.resolve(u.searchParams.get("code"));
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const port = /** @type {import("node:net").AddressInfo} */ (server.address()).port;
  const redirectUri = `http://127.0.0.1:${port}/callback`;
  const url = new URL(o.authorizeUrl);
  for (const [k, v] of Object.entries({ response_type: "code", client_id: o.clientId, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: "S256", state, ...(o.scope ? { scope: o.scope } : {}), ...(o.params ?? {}) })) {
    url.searchParams.set(k, v);
  }
  const opened = o.open === false ? false : openBrowser(url.toString());
  o.onUrl?.(url.toString(), opened);
  const timer = setTimeout(() => finish.reject(new CliError("Sign-in timed out", { code: "timeout", exit: EXIT.auth, next: "Run the login command again." })), o.timeoutMs ?? 5 * 60_000);
  try {
    const code = await done;
    const { data } = await request(
      { method: "POST", url: o.tokenUrl, form: { grant_type: "authorization_code", client_id: o.clientId, code, code_verifier: verifier, redirect_uri: redirectUri } },
      { fetch: o.fetch },
    );
    return withExpiry(data);
  } finally {
    clearTimeout(timer);
    server.close();
  }
}

/**
 * The device flow: show a code, the person approves it anywhere, we poll.
 * @param {{ deviceUrl: string, tokenUrl: string, clientId: string, scope?: string, onCode: (c: { userCode: string, verificationUri: string, verificationUriComplete?: string }) => void, fetch?: typeof fetch, sleep?: (ms: number) => Promise<void> }} o
 */
export async function deviceLogin(o) {
  const sleep = o.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
  const { data: start } = await request({ method: "POST", url: o.deviceUrl, form: { client_id: o.clientId, ...(o.scope ? { scope: o.scope } : {}) } }, { fetch: o.fetch });
  o.onCode({ userCode: start.user_code, verificationUri: start.verification_uri, verificationUriComplete: start.verification_uri_complete });
  let interval = Math.max(1, Number(start.interval) || 5);
  const until = Date.now() + (Number(start.expires_in) || 600) * 1000;
  while (Date.now() < until) {
    await sleep(interval * 1000);
    try {
      const { data } = await request(
        { method: "POST", url: o.tokenUrl, form: { grant_type: "urn:ietf:params:oauth:grant-type:device_code", device_code: start.device_code, client_id: o.clientId } },
        { fetch: o.fetch },
      );
      return withExpiry(data);
    } catch (e) {
      if (e.code === "authorization_pending") continue;
      if (e.code === "slow_down") {
        interval += 5;
        continue;
      }
      throw new CliError(e.code === "access_denied" ? "Sign-in was cancelled" : e.code === "expired_token" ? "The code expired" : e.message, { code: e.code, exit: EXIT.auth, next: "Run the login command again." });
    }
  }
  throw new CliError("The code expired", { code: "expired_token", exit: EXIT.auth, next: "Run the login command again." });
}

/**
 * Swaps a refresh token for new tokens (the old one stops working: save the new one at once).
 * @param {{ tokenUrl: string, clientId: string, refreshToken: string, fetch?: typeof fetch }} o
 */
export async function refreshTokens(o) {
  const { data } = await request({ method: "POST", url: o.tokenUrl, form: { grant_type: "refresh_token", client_id: o.clientId, refresh_token: o.refreshToken } }, { fetch: o.fetch });
  return withExpiry(data);
}

function withExpiry(data) {
  if (!data?.access_token) throw new CliError("The sign-in answer had no token", { code: "invalid_token_response", exit: EXIT.auth });
  return { ...data, expires_at: data.expires_in ? Date.now() + Number(data.expires_in) * 1000 : null };
}

/** True when a saved token is past (or within a minute of) its expiry. */
export const tokenExpired = (auth, now = Date.now()) => Boolean(auth?.expires_at && auth.expires_at - 60_000 <= now);
