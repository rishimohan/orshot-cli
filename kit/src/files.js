// Saving rendered files for --out: a file path, or a folder (an existing one, or
// a path ending in "/") that gets <name>[-<page>].<ext> files.

import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, extname, join } from "node:path";
import { request } from "./http.js";

const isFolder = (out) => /[\\/]$/.test(out) || (existsSync(out) && statSync(out).isDirectory());

const extOf = (url) => {
  try {
    return extname(new URL(url).pathname).toLowerCase();
  } catch {
    return "";
  }
};

/**
 * Where each file goes. One file keeps a file path as given; several get
 * -<page> before the extension. In a folder, files are named after `name`.
 * @param {{ url: string, page?: number }[]} files
 * @param {string} out
 * @param {string} [name]
 */
export function outputPaths(files, out, name = "render") {
  const folder = isFolder(out);
  return files.map((f, i) => {
    const page = f.page ?? i + 1;
    if (folder) return join(out, `${name}${files.length > 1 ? `-${page}` : ""}${extOf(f.url)}`);
    return files.length === 1 ? out : out.replace(/(\.[A-Za-z0-9]+)?$/, (ext) => `-${page}${ext || ""}`);
  });
}

/**
 * Downloads each file to its path from outputPaths.
 * @param {{ url: string, page?: number }[]} files
 * @param {string} out
 * @param {{ fetch?: typeof fetch, name?: string }} [opts]
 */
export async function saveFiles(files, out, { fetch, name } = {}) {
  const paths = outputPaths(files, out, name);
  const saved = [];
  for (const [i, f] of files.entries()) {
    const res = await request({ url: f.url, raw: true, timeoutMs: 300_000 }, { fetch });
    mkdirSync(dirname(paths[i]), { recursive: true });
    writeFileSync(paths[i], res.bytes);
    saved.push({ file: paths[i], bytes: res.bytes.length });
  }
  return saved;
}
