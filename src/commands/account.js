// Signing in, who you are, which workspace.

import { CliError, EXIT, deviceLogin, loopbackLogin, table } from "@cli/kit";

const G = "Account";

async function readStdin() {
  if (process.stdin.isTTY) throw new CliError("Pipe the key in: echo $ORSHOT_API_KEY | orshot login --with-key", { code: "usage", exit: EXIT.usage });
  let data = "";
  for await (const chunk of process.stdin) data += chunk;
  return data.trim();
}

/** /v1/me, trimmed to what a person or agent needs to see. */
async function me(os) {
  const { data } = await os.api("GET", "/v1/me");
  const d = data?.data ?? {};
  return {
    email: d.email ?? null,
    name: d.name ?? null,
    workspaces: (d.workspaces ?? []).map((w) => ({ id: w.id, slug: w.slug, name: w.name })),
    plan: d.plan ? { title: d.plan.title ?? null, type: d.plan.type ?? null, is_trial: Boolean(d.plan.is_trial) } : null,
  };
}

export const accountCommands = [
  {
    name: "login",
    group: G,
    summary: "Sign in with your browser (--device for machines without one, --with-key to save a key)",
    description:
      "Signs in through orshot.com and lets you pick the workspaces this CLI may use; it can then switch between them (`orshot workspaces use`) and run every Orshot operation (`orshot tools`). Agents, cron jobs and CI don't need this: set ORSHOT_API_KEY instead.",
    flags: {
      device: { type: "boolean", summary: "Show a code to approve on any device (no browser here)" },
      "no-browser": { type: "boolean", summary: "Print the sign-in link instead of opening it" },
      timeout: { type: "number", summary: "Seconds to wait for you to approve", default: 300, placeholder: "s" },
      "with-key": { type: "boolean", summary: "Read an API key from stdin and save it (echo $KEY | orshot login --with-key)" },
    },
    examples: ["login", "login --device", "$ echo $ORSHOT_API_KEY | orshot login --with-key"],
    auth: false,
    run: async ({ flags, out, os, fetch, legacyKey }) => {
      if (flags.withKey) {
        const key = legacyKey ?? (await readStdin());
        if (!key) throw new CliError("stdin had no API key", { code: "invalid_api_key", exit: EXIT.auth });
        os.config.update(os.profileName, { key, oauth: undefined, workspace: undefined });
        os.profile.key = key;
        delete os.profile.oauth;
        const who = await me(os);
        return out.result({ signed_in: true, method: "api_key", ...who, profile: os.profileName }, (r) => `Saved the key for profile "${r.profile}" (workspace ${r.workspaces[0]?.name ?? "?"}).`);
      }
      const common = { clientId: os.clientId, tokenUrl: `${os.urls.api}/v1/oauth/token`, fetch };
      let tokens;
      try {
        tokens = flags.device
          ? await deviceLogin({
              ...common,
              deviceUrl: `${os.urls.api}/v1/oauth/device/code`,
              onCode: (c) => out.notice(`Open ${c.verificationUriComplete ?? c.verificationUri} and approve the code ${c.userCode}\nWaiting...`),
            })
          : await loopbackLogin({
              ...common,
              product: "Orshot",
              authorizeUrl: `${os.urls.site}/oauth/authorize`,
              open: !flags.noBrowser,
              timeoutMs: (flags.timeout ?? 300) * 1000,
              onUrl: (url, opened) => out.notice(opened ? `Opening your browser to sign in to Orshot...\nIf it didn't open: ${url}` : `Open this link to sign in to Orshot:\n${url}`),
            });
      } catch (e) {
        if (e.code === "invalid_client") throw new CliError(`Orshot doesn't know the CLI's sign-in app (${os.clientId}) yet`, { code: "invalid_client", exit: EXIT.auth, next: "Use an API key for now: set ORSHOT_API_KEY." });
        throw e;
      }
      const oauth = { access_token: tokens.access_token, refresh_token: tokens.refresh_token, expires_at: tokens.expires_at, scope: tokens.scope, workspace_ids: tokens.workspace_ids ?? [], client_id: os.clientId };
      os.config.update(os.profileName, { oauth, key: undefined, workspace: oauth.workspace_ids[0] });
      Object.assign(os.profile, { oauth, workspace: oauth.workspace_ids[0] });
      delete os.profile.key;
      const who = await me(os).catch(() => ({ workspaces: [] }));
      out.result(
        { signed_in: true, method: "oauth", ...who, workspace: oauth.workspace_ids[0] ?? null, profile: os.profileName },
        (r, c) => `${c.green("✓")} Signed in${r.email ? ` as ${r.email}` : ""}.\nWorkspaces: ${r.workspaces.map((w) => `${w.name} (${w.id})`).join(", ") || "-"}${r.workspaces.length > 1 ? "\nSwitch with: orshot workspaces use <id>" : ""}`,
      );
    },
  },
  {
    name: "logout",
    group: G,
    summary: "Forget the saved key or sign-in on this machine",
    description: "Removes this profile's saved key or tokens. To revoke the browser sign-in itself, disconnect it under Settings → Connected apps.",
    auth: false,
    run: async ({ out, os }) => {
      os.config.remove(os.profileName);
      out.result({ signed_out: true, profile: os.profileName }, () => `Signed out of profile "${os.profileName}".`);
    },
  },
  {
    name: "whoami",
    group: G,
    summary: "Show the account, workspace and plan this CLI uses",
    examples: ["whoami", "whoami --json"],
    run: async ({ out, os }) => {
      const a = os.need();
      const who = await me(os);
      const current = a.type === "key" ? who.workspaces[0] : who.workspaces.find((w) => String(w.id) === String(os.workspace())) ?? null;
      out.result(
        { method: a.type === "key" ? "api_key" : "oauth", ...(a.type === "key" ? { key_source: a.source } : {}), email: who.email, workspace: current, workspaces: who.workspaces, plan: who.plan },
        (r, c) => `${r.email ? c.bold(r.email) : "Signed in"} (${r.method === "api_key" ? `API key, ${r.key_source}` : "browser sign-in"})\nWorkspace: ${r.workspace ? `${r.workspace.name} (${r.workspace.id})` : "-"}${r.plan?.title ? `\nPlan: ${r.plan.title}${r.plan.is_trial ? " (trial)" : ""}` : ""}`,
      );
    },
  },
  {
    name: "workspaces list",
    group: G,
    summary: "List the workspaces this sign-in reaches",
    run: async ({ out, os }) => {
      const who = await me(os);
      const cur = os.need().type === "key" ? who.workspaces[0]?.id : os.workspace();
      out.result(
        who.workspaces.map((w) => ({ ...w, current: String(w.id) === String(cur) })),
        (rows) => table(rows, ["id", "slug", "name", "current"]),
      );
    },
  },
  {
    name: "workspaces use",
    group: G,
    summary: "Pick the workspace later commands use (browser sign-in)",
    args: [{ name: "workspace", summary: "Its id or slug (from workspaces list)", required: true }],
    run: async ({ args, out, os }) => {
      if (os.need().type === "key") throw new CliError("An API key belongs to one workspace already", { code: "usage", exit: EXIT.usage, next: "Use that workspace's own key, or `orshot login`." });
      const who = await me(os);
      const w = who.workspaces.find((x) => String(x.id) === args.workspace || x.slug === args.workspace);
      if (!w) throw new CliError(`This sign-in doesn't reach "${args.workspace}"`, { code: "workspace_not_accessible", exit: EXIT.plan, next: `It reaches: ${who.workspaces.map((x) => `${x.slug} (${x.id})`).join(", ")}. Run \`orshot login\` again to add one.` });
      os.config.update(os.profileName, { workspace: w.id });
      out.result({ workspace: w }, () => `Using ${w.name} (${w.id}).`);
    },
  },
];
