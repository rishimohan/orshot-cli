// The docs page's Commands section, written from the command table
// (pnpm --filter <cli> reference). A test fails when the page drifts.

import { referenceMarkdown, withReference } from "@cli/kit";
import { buildCli } from "./cli.js";

export const PAGE = new URL("../../web/content/docs/cli.mdx", import.meta.url);

/** The page with a fresh Commands section (default URLs, not this machine's env). */
export function referencePage(current) {
  const cli = buildCli({});
  const commands = cli.commands.filter((c) => c.group !== "Help");
  return withReference(current, referenceMarkdown({ bin: "orshot", commands }));
}
