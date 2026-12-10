// Who this call is and where it goes. Two ways in, both reach the REST API:
// - an API key (ORSHOT_API_KEY or --api-key): bound to one workspace. Agents,
//   CI, cron jobs and servers use this.
// - `orshot login` (OAuth in the browser, or --device): a person's sign-in to
//   the workspaces they picked; `orshot workspaces use` switches between them,
//   and `orshot tools` reaches every operation of Orshot's MCP server.

import { CliError, EXIT, createMcpClient, openConfig, refreshTokens, request, tokenExpired } from "@cli/kit";

export const VERSION = process.env.ORSHOT_CLI_VERSION || "3.0.0-dev";
/** The CLI's OAuth app (a first-party client row in Orshot's OAuth clients). */
// The "Orshot CLI" OAuth client on orshot.com (Admin → 3rd Party Apps: first
// party, public, loopback redirect). ORSHOT_OAUTH_CLIENT_ID points it at
// another server's client, e.g. a local dev stack.
export const OAUTH_CLIENT_ID = "1796928647368_3guCGD-MnoeJABnfUgK2bA";
export const clientIdOf = (env) => env.ORSHOT_OAUTH_CLIENT_ID || OAUTH_CLIENT_ID;
/** Attribution: renders made here show as "CLI" in the workspace's logs. */
export const SOURCE = "orshot-cli";

/** The service addresses; ORSHOT_*_URL point the CLI at a local stack. */
export function urls(env) {
  return {
    api: (env.ORSHOT_API_URL || env.ORSHOT_DOMAIN || "https://api.orshot.com").replace(/\/$/, ""),
    site: (env.ORSHOT_SITE_URL || "https://orshot.com").replace(/\/$/, ""),
    mcp: (env.ORSHOT_MCP_URL || "https://mcp.orshot.com/full").replace(/\/$/, ""),
  };
}

export const WORKSPACE_FLAG = { workspace: { type: "string", summary: "The workspace (id or slug) for this call, with a browser sign-in", placeholder: "id" } };

export function orshotContext(base) {
  const { env, flags, fetch } = base;
  const u = urls(env);
  const config = openConfig("orshot", { env });
  const profileName = config.profileName(flags.profile);
  const profile = config.profile(profileName);
  const clientId = clientIdOf(env);

  function auth() {
    const key = flags.apiKey || env.ORSHOT_API_KEY || profile.key;
    if (key) return { type: "key", key, source: flags.apiKey ? "--api-key" : env.ORSHOT_API_KEY ? "ORSHOT_API_KEY" : "saved key" };
    if (profile.oauth?.access_token) return { type: "oauth", ...profile.oauth };
    return null;
  }

  function need() {
    const a = auth();
    if (!a) {
      throw new CliError("Not signed in to Orshot", {
        code: "not_signed_in",
        exit: EXIT.auth,
        next: "Set ORSHOT_API_KEY to a key from API Keys in your workspace (https://orshot.com/workspace), or run `orshot login` to sign in with your browser.",
      });
    }
    return a;
  }

  async function accessToken() {
    const a = need();
    if (a.type !== "oauth") throw new CliError("This needs `orshot login`", { code: "login_required", exit: EXIT.auth });
    if (!tokenExpired(a)) return a.access_token;
    if (!a.refresh_token) throw new CliError("Your sign-in ran out", { code: "token_expired", exit: EXIT.auth, next: "Run `orshot login` again." });
    try {
      const next = await refreshTokens({ tokenUrl: `${u.api}/v1/oauth/token`, clientId: a.client_id || clientId, refreshToken: a.refresh_token, fetch });
      const saved = { ...a, access_token: next.access_token, refresh_token: next.refresh_token ?? a.refresh_token, expires_at: next.expires_at, type: undefined };
      config.update(profileName, { oauth: saved });
      profile.oauth = saved;
      return next.access_token;
    } catch (e) {
      throw new CliError("Your sign-in ran out", { code: "token_expired", exit: EXIT.auth, next: "Run `orshot login` again.", details: { cause: e.code } });
    }
  }

  /** The workspace an OAuth call acts in: --workspace, the saved one, or the token's first. */
  const workspace = () => flags.workspace || profile.workspace || profile.oauth?.workspace_ids?.[0] || null;

  const baseHeaders = () => ({ "user-agent": `orshot-cli/${VERSION} node/${process.versions.node}`, "x-orshot-source-client": SOURCE });

  /** One REST call with whichever sign-in this run has. */
  async function api(method, path, { query, body, headers, raw, timeoutMs } = {}) {
    const a = need();
    const token = a.type === "key" ? a.key : await accessToken();
    const ws = a.type === "oauth" ? workspace() : null;
    try {
      return await call(method, path, { query, body, headers, raw, timeoutMs }, a, token, ws);
    } catch (e) {
      // Orshot answers an unknown key or token with 403 "Access Forbidden…".
      if (e.status === 403 && /^Access Forbidden/i.test(e.message ?? "")) {
        throw new CliError(a.type === "key" ? `Orshot didn't accept this API key (${a.source})` : "Orshot didn't accept this sign-in", {
          code: a.type === "key" ? "invalid_api_key" : "invalid_token",
          exit: EXIT.auth,
          status: 403,
          next: a.type === "key" ? "Copy a key from API Keys in your workspace (https://orshot.com/workspace)." : "Run `orshot login` again.",
        });
      }
      throw e;
    }
  }

  function call(method, path, { query, body, headers, raw, timeoutMs }, a, token, ws) {
    return request(
      {
        method,
        url: `${u.api}${path}`,
        query,
        body,
        raw,
        timeoutMs,
        headers: { authorization: `Bearer ${token}`, ...baseHeaders(), ...(ws ? { "x-workspace-id": String(ws) } : {}), ...(headers ?? {}) },
      },
      { fetch },
    );
  }

  let mcpClient;
  async function mcp() {
    if (need().type !== "oauth") {
      throw new CliError("`tools` runs Orshot's MCP operations, which need a browser sign-in", { code: "login_required", exit: EXIT.auth, next: "Run `orshot login`. With an API key, use the named commands or `orshot api get /v1/...`." });
    }
    const ws = workspace();
    return (mcpClient ??= createMcpClient({ url: u.mcp, token: accessToken, headers: { ...baseHeaders(), ...(ws ? { "x-workspace-id": String(ws) } : {}) }, fetch, clientName: SOURCE, clientVersion: VERSION }));
  }

  return { os: { urls: u, config, profileName, profile, clientId, auth, need, api, mcp, accessToken, workspace } };
}
