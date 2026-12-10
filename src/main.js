#!/usr/bin/env node
import { buildCli } from "./cli.js";

const [major] = process.versions.node.split(".").map(Number);
if (major < 20) {
  process.stderr.write(`orshot needs Node.js 20 or newer (this is ${process.versions.node}).\n`);
  process.exit(1);
}

process.exitCode = await buildCli().run(process.argv.slice(2));
