// orshot-cli 2.x compatibility: its commands and its saved key keep working.

import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** The old commands, rewritten to the new ones (same results, new output). */
export function translateLegacy(argv) {
  const [a, b, ...rest] = argv;
  const flags = (list) => {
    const out = [];
    for (let i = 0; i < list.length; i++) {
      const x = list[i];
      if (x === "-j") out.push("--json");
      else if (x === "--modification") out.push("--modify");
      else if (x === "--output") out.push("--out");
      else if (x === "-t" || x === "--type" || x === "-d" || x === "--domain") i++; // the URL type is always url now; domain: ORSHOT_API_URL
      else if (/^--(type|domain)=/.test(x)) continue;
      else if (x === "-i" || x === "--interactive") continue;
      else if (x === "-p" || x === "--pages") {
        const pages = [];
        while (/^\d+$/.test(list[i + 1] ?? "")) pages.push(list[++i]);
        out.push("--pages", pages.join(","));
      } else out.push(x);
    }
    return out;
  };
  if (a === "generate" && b === "studio") return { argv: ["render", ...flags(rest)], legacy: "generate studio → render" };
  if (a === "generate" && b === "library") return { argv: ["render", ...flags(rest), "--library"], legacy: "generate library → render --library" };
  if (a === "templates" && b === "library") return { argv: ["library", "list", ...flags(rest)], legacy: "templates library → library list" };
  if (a === "templates" && b === "studio") return { argv: ["templates", "list", ...flags(rest)], legacy: "templates studio → templates list" };
  if (a === "templates" && b === "modifications") {
    const studio = rest.some((x, i) => (x === "-t" || x === "--type") && rest[i + 1] === "studio") || rest.includes("--type=studio");
    return { argv: studio ? ["templates", "fields", ...flags(rest)] : ["library", "fields", ...flags(rest)], legacy: `templates modifications → ${studio ? "templates" : "library"} fields` };
  }
  if (a === "auth" && b === "status") return { argv: ["whoami", ...flags(rest)], legacy: "auth status → whoami" };
  if (a === "auth" && b === "logout") return { argv: ["logout", ...flags(rest)], legacy: "auth logout → logout" };
  if (a === "auth" && b === "login") {
    const key = rest.find((x) => !x.startsWith("-"));
    if (!key) return { argv: ["login", ...flags(rest)], legacy: "auth login → login" };
    return { argv: ["login", "--with-key", ...flags(rest.filter((x) => x !== key))], legacy: "auth login <key> → login --with-key", key };
  }
  return { argv };
}

/** Where `conf` (orshot-cli 2.x) kept its settings. */
export function legacyConfigFile(env = process.env, platform = process.platform) {
  if (env.ORSHOT_LEGACY_CONFIG) return env.ORSHOT_LEGACY_CONFIG;
  const home = env.HOME || homedir();
  if (platform === "darwin") return join(home, "Library", "Preferences", "orshot-cli-nodejs", "config.json");
  if (platform === "win32") return join(env.APPDATA || join(home, "AppData", "Roaming"), "orshot-cli-nodejs", "Config", "config.json");
  return join(env.XDG_CONFIG_HOME || join(home, ".config"), "orshot-cli-nodejs", "config.json");
}

/**
 * Brings a 2.x key into the default profile once, when this CLI has nothing
 * saved yet. The old file stays as it is.
 */
export function migrateLegacyConfig(config, env = process.env) {
  if (Object.keys(config.data.profiles ?? {}).length || config.data.migrated) return null;
  const file = legacyConfigFile(env);
  if (!existsSync(file)) return null;
  let old;
  try {
    old = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    return null;
  }
  if (typeof old?.apiKey !== "string" || !old.apiKey) return null;
  // Marked first so a later logout doesn't bring the old key back.
  config.data.migrated = true;
  config.update("default", { key: old.apiKey });
  return { from: file };
}
