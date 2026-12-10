// What a project is built with, read from its files: the language, the
// framework, and the package manager. `init` uses it to write code in the
// project's own stack; an agent can pass --stack to override it.

import { existsSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const read = (file) => {
  try {
    return readFileSync(file, "utf8");
  } catch {
    return "";
  }
};

/**
 * @param {string} dir
 * @returns {{ language: "node" | "python" | "ruby" | "php" | "go" | null, stack: string, typescript: boolean, packageManager: string | null, srcDir: boolean }}
 *   stack: nextjs-app, nextjs-pages, react-router, react, nuxt, vue, sveltekit, angular, astro, express, node,
 *          rails, ruby, laravel, php, django, flask, fastapi, python, go, html, other
 */
export function detectStack(dir) {
  const has = (p) => existsSync(join(dir, p));
  const pkgText = read(join(dir, "package.json"));
  if (pkgText) {
    let pkg = {};
    try {
      pkg = JSON.parse(pkgText);
    } catch {}
    const deps = { ...(pkg.dependencies ?? {}), ...(pkg.devDependencies ?? {}) };
    const dep = (name) => Object.prototype.hasOwnProperty.call(deps, name);
    const depPrefix = (p) => Object.keys(deps).some((d) => d.startsWith(p));
    const srcDir = has("src/app") || has("src/pages");
    const base = { language: /** @type {const} */ ("node"), typescript: has("tsconfig.json") || dep("typescript"), packageManager: packageManager(dir, pkg), srcDir };
    if (dep("next")) return { ...base, stack: has("app") || has("src/app") ? "nextjs-app" : "nextjs-pages" };
    if (depPrefix("@react-router/") || depPrefix("@remix-run/")) return { ...base, stack: "react-router" };
    if (dep("nuxt")) return { ...base, stack: "nuxt" };
    if (dep("@sveltejs/kit")) return { ...base, stack: "sveltekit" };
    if (dep("@angular/core")) return { ...base, stack: "angular" };
    if (dep("astro")) return { ...base, stack: "astro" };
    if (dep("react")) return { ...base, stack: "react" };
    if (dep("vue")) return { ...base, stack: "vue" };
    if (["express", "fastify", "koa", "hono"].some(dep)) return { ...base, stack: "express" };
    return { ...base, stack: "node" };
  }
  const none = { typescript: false, packageManager: null, srcDir: false };
  const gemfile = read(join(dir, "Gemfile"));
  if (gemfile) return { ...none, language: "ruby", stack: /\brails\b/.test(gemfile) ? "rails" : "ruby" };
  const composer = read(join(dir, "composer.json"));
  if (composer) return { ...none, language: "php", stack: composer.includes("laravel/framework") ? "laravel" : "php" };
  const py = [read(join(dir, "requirements.txt")), read(join(dir, "pyproject.toml")), read(join(dir, "Pipfile"))].join("\n").toLowerCase();
  if (py.trim() || has("manage.py")) {
    const stack = has("manage.py") || /\bdjango\b/.test(py) ? "django" : /\bfastapi\b/.test(py) ? "fastapi" : /\bflask\b/.test(py) ? "flask" : "python";
    return { ...none, language: "python", stack };
  }
  if (has("go.mod")) return { ...none, language: "go", stack: "go" };
  let files = [];
  try {
    files = readdirSync(dir);
  } catch {}
  if (files.some((f) => f.endsWith(".php"))) return { ...none, language: "php", stack: "php" };
  if (files.some((f) => f.endsWith(".html"))) return { ...none, language: null, stack: "html" };
  return { ...none, language: null, stack: "other" };
}

function packageManager(dir, pkg) {
  if (typeof pkg.packageManager === "string") return pkg.packageManager.split("@")[0];
  if (existsSync(join(dir, "pnpm-lock.yaml"))) return "pnpm";
  if (existsSync(join(dir, "yarn.lock"))) return "yarn";
  if (existsSync(join(dir, "bun.lockb")) || existsSync(join(dir, "bun.lock"))) return "bun";
  return "npm";
}
