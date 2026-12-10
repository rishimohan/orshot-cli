# Orshot CLI

Render your [Orshot](https://orshot.com) templates to images, PDFs and videos from the terminal or a coding agent, read the docs live, and add the render call to your app.

[![npm](https://img.shields.io/npm/v/orshot-cli)](https://www.npmjs.com/package/orshot-cli)

## Install

```bash
npm install -g orshot-cli      # or run it without installing: npx orshot-cli <command>
```

Needs Node.js 20 or newer.

## Sign in

```bash
orshot login                   # in your browser; adds your workspaces and `orshot tools`
export ORSHOT_API_KEY=...      # or an API key, for agents, CI and servers
```

An API key (`ORSHOT_API_KEY`, `--api-key` or `orshot login --with-key`) wins over a browser sign-in. `orshot whoami` shows which one is in use.

## Render

```bash
orshot templates list
orshot templates fields 1234                       # the values a template takes
orshot render 1234 -m title="Summer sale" --out card.png
orshot render 1234 --format pdf --out ./renders/   # a folder works too
orshot render 1234 --format mp4 --out promo.mp4    # videos run as a job; the CLI waits
```

A render is never retried by the CLI, so it is never billed twice.

## Add Orshot to your app

```bash
orshot init --template 1234    # writes a typed render helper with the template's fields
```

It writes TypeScript, JavaScript or Python for the app in the current folder, or prints a curl call for other languages.

## For coding agents

- Every command prints JSON when it isn't run in a terminal (or with `--json`). Errors go to stderr with a code, the next step and a fixed exit code.
- `orshot context` prints a short brief: the account, the workspace and the commands to use.
- `orshot commands` lists every command and flag as JSON.
- `orshot docs search <words>` and `orshot docs <page>` read the docs live from orshot.com, never a copy.
- `orshot agent setup` adds the Orshot MCP server and agent skills to Claude Code and Cursor.

## Coming from 2.x

Your saved key and the old commands (`orshot generate studio`, `orshot auth login`, `orshot templates studio`) keep working and print their new form.

## Docs

Every command and flag: https://orshot.com/docs/cli

## Source

This repository is published from Orshot's main codebase on each release, so pull requests here are copied over by hand. Issues and ideas are welcome. Full docs: https://orshot.com/docs/cli

```bash
npm install
npm test
npm run build   # dist/orshot.js
```
