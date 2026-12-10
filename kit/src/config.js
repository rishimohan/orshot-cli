// Where a CLI keeps its sign-in and choices: one JSON file per CLI, readable
// only by the user (0600), in the platform's config folder. Profiles let one
// person hold several accounts (orshot --profile work ...).

import { mkdirSync, readFileSync, renameSync, writeFileSync, chmodSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";

/** The config folder for a CLI: $XDG_CONFIG_HOME, %APPDATA% or ~/.config. */
export function configDir(name, env = process.env) {
  if (env[`${name.toUpperCase().replace(/-/g, "_")}_CONFIG_DIR`]) return env[`${name.toUpperCase().replace(/-/g, "_")}_CONFIG_DIR`];
  if (process.platform === "win32" && env.APPDATA) return join(env.APPDATA, name);
  return join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), name);
}

/**
 * @param {string} name  the CLI's name (orshot, muzekit)
 * @param {{ env?: NodeJS.ProcessEnv, dir?: string }} [o]
 */
export function openConfig(name, { env = process.env, dir } = {}) {
  const file = join(dir ?? configDir(name, env), "config.json");
  /** @type {{ current: string, profiles: Record<string, any> }} */
  let data = { current: "default", profiles: {} };
  if (existsSync(file)) {
    try {
      const read = JSON.parse(readFileSync(file, "utf8"));
      if (read && typeof read === "object") data = { ...read, current: read.current || "default", profiles: read.profiles ?? {} };
    } catch {}
  }
  const save = () => {
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    const tmp = `${file}.${process.pid}.tmp`;
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 });
    renameSync(tmp, file);
    try {
      chmodSync(file, 0o600);
    } catch {}
  };
  return {
    file,
    get data() {
      return data;
    },
    /** The profile in use: --profile, then the saved current one. */
    profileName(flag) {
      return flag || env[`${name.toUpperCase()}_PROFILE`] || data.current || "default";
    },
    profile(profileName) {
      return data.profiles[profileName] ?? {};
    },
    /** Merges into a profile and saves (undefined values remove keys). */
    update(profileName, patch) {
      const next = { ...(data.profiles[profileName] ?? {}), ...patch };
      for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
      data.profiles[profileName] = next;
      save();
      return next;
    },
    remove(profileName) {
      delete data.profiles[profileName];
      save();
    },
    use(profileName) {
      data.current = profileName;
      save();
    },
  };
}
