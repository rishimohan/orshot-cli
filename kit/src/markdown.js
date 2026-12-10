// Markdown for a terminal: headings bold, code dimmed and indented, links as
// "text (url)". Only for people at a terminal; pipes and agents get the raw
// markdown, which they read better.

/**
 * @param {string} md
 * @param {{ bold: (s: string) => string, dim: (s: string) => string, cyan: (s: string) => string, underline: (s: string) => string }} c
 */
export function renderMarkdown(md, c) {
  const out = [];
  let fence = false;
  for (const line of md.replace(/\r\n/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) {
      fence = !fence;
      out.push(c.dim(fence ? `  ${line.replace(/^\s*(```|~~~)/, "──").trim()}` : "  ──"));
      continue;
    }
    if (fence) {
      out.push(c.dim(`  ${line}`));
      continue;
    }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) {
      const text = inline(h[2], c);
      out.push(h[1].length <= 2 ? `\n${c.bold(c.underline(text))}` : `\n${c.bold(text)}`);
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      out.push(c.dim(`│ ${inline(line.replace(/^\s*>\s?/, ""), c)}`));
      continue;
    }
    out.push(inline(line.replace(/^(\s*)[-*]\s+/, "$1• "), c));
  }
  return out.join("\n").replace(/\n{3,}/g, "\n\n").trim();
}

function inline(s, c) {
  return s
    .replace(/\*\*([^*]+)\*\*/g, (_, t) => c.bold(t))
    .replace(/`([^`]+)`/g, (_, t) => c.cyan(t))
    .replace(/!\[([^\]]*)\]\(([^)]+)\)/g, (_, t, u) => `[image: ${t || u}]`)
    .replace(/\[([^\]]+)\]\(([^)]+)\)/g, (_, t, u) => (t === u ? u : `${t} ${c.dim(`(${u})`)}`));
}
