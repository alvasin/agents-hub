# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com), and the project follows [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- Project scaffold: TypeScript, tsup, vitest, Biome, CI on Windows, macOS and Linux.
- `agents-hub --version` and `--help`.
- Adapters for Claude Code (`CLAUDE.md` with `@` imports) and Codex (composed `AGENTS.md`), skills linked into each agent home.
- `sync` (`--dry-run`, `--target`, `--quiet`), `status` and `doctor` commands; global `--hub`, `--json`, `--verbose`.
- `init [dir]` creates a hub or registers an existing one, and installs git hooks that run `sync` after a pull or checkout; `sync.auto: false` turns them off.
- The hub is found through `--hub`, `AGENTS_HUB_DIR` or the path saved by `init`.
