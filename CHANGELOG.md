# Changelog

## [3.0.0] - 2026-12

A rewrite for coding agents and scripts. Full docs: https://orshot.com/docs/cli

### Added

- `orshot login` signs in with your browser (OAuth), `--device` for machines without one, and `--with-key` to save an API key. `ORSHOT_API_KEY` or `--api-key` still work and win over a sign-in.
- `orshot workspaces list` and `orshot workspaces use` for accounts with more than one workspace.
- `orshot render <id> -m key=value --out <file or folder>` renders images, PDFs and videos. Videos run as a job and the CLI waits for them. A render is never retried, so it is never billed twice.
- `orshot templates list/get/fields/duplicate/delete/open`, `orshot library list/fields`, `orshot renders list/get/cancel`, `orshot logs`, `orshot webhooks list/create/test/deliveries/delete`.
- `orshot init` adds a typed render helper with the template's fields to the app in the current folder (TypeScript, JavaScript or Python).
- `orshot docs` and `orshot docs search` read the docs live from orshot.com.
- `orshot tools` runs Orshot MCP tools from the terminal, `orshot api` calls any endpoint, `orshot agent setup` connects a coding agent, `orshot context` prints a brief for an agent.
- JSON output when piped, errors on stderr with stable codes and exit codes.

### Changed

- One file with no dependencies, so `npx orshot-cli` starts fast. Needs Node.js 20 or newer.
- 2.x commands (`generate studio/library`, `templates studio/library/modifications`, `auth login/status/logout`) still work and print the new form. A key saved by 2.x is picked up.

## [1.0.0] - 2025-01-29

### Added

- Initial release of Orshot CLI
- Authentication commands (`login`, `logout`, `whoami`)
- Template management commands (`library`, `studio`, `modifications`)
- Image generation commands for library and studio templates
- Support for multiple output formats (PNG, JPG, WebP, PDF)
- Support for different response types (base64, binary, URL)
- Interactive mode for setting template modifications/data
- Comprehensive error handling and user-friendly messages
- Configuration management with persistent storage
- Detailed help documentation

### Features

- **Authentication**: Secure API key storage and validation
- **Templates**: List and explore available templates
- **Generation**: Generate images with custom modifications
- **Formats**: Support for PNG, JPG, WebP, and PDF outputs
- **Interactive Mode**: Guided modification setup
- **JSON Output**: Machine-readable output option
- **File Management**: Automatic file saving with custom names
