# Changelog

All notable changes to this project are documented in this file.
The format is based on [Keep a Changelog](https://keepachangelog.com), and the project follows [Semantic Versioning](https://semver.org).

## [Unreleased]

### Added

- MCP servers: describe a server once under `mcp` in `agents-hub.local.yaml`, and `sync` adds it to Claude Code, Codex, Gemini CLI, Copilot CLI and OpenCode in the form each of them understands. A server you added to an agent yourself, or changed there, is never overwritten. `status`, `sync` and `doctor` say when an agent cannot take a server. Claude Code servers are changed with its own `claude mcp` command.
- `agents-hub pull` gets the changes another computer pushed and syncs the agents. When both computers changed the hub, the changes are merged. If they conflict, the merge is cancelled and the files are listed; uncommitted changes, including files git ignores, are never overwritten. With autosync off the agents wait for `agents-hub sync`. `--dry-run` shows what would come.
- `agents-hub plugins sync` installs the plugins listed in `agents-hub.yaml` into Claude Code and Codex with the agents' own commands, also on a new computer. Every workspace names its plugins, or `"*"` for all; without that it gets none. `--dry-run` shows what is missing, and nothing is removed or updated.
- `agents-hub init [dir] --from <url>` connects a hub from another computer: it clones the repository into `~/agents-hub` or the given folder, remembers it and copies the skills and instructions of this computer's agents into it, unless you add `--no-import`. The agents change only at the next `sync`. If the repository cannot be cloned or is not a hub, nothing is left behind, and a hub that still has agents is not replaced until you run `eject`.
- The setup wizard starts by asking whether you already have a hub on another computer, and connects it by the address of its repository.

### Changed

- In a terminal, `skills disable`, `skills enable`, `skills keep`, `skills remove` and `remove` show the result of the sync in a frame, like the other commands do.

### Fixed

- `init ~/my-hub` uses the home folder also in shells that pass `~` on as it is, such as Windows PowerShell. It used to create a folder named `~`.
- One agent that cannot be synced, for example because an instruction file of its workspace is missing, no longer stops the others. `sync`, `status` and `doctor` name it and its error, and `sync` and `status` exit with code 1. In `--json` it has `kind: "failed"` and `error`.
- A skill repository that cannot be downloaded no longer stops `sync`, `status`, `skills`, `import` and `update` for everything else. Its version downloaded earlier stays in use; without one, the links to its skills and its version in `agents-hub.lock` are left as they are. A new version replaces the old one only after it is downloaded. `sync`, `status`, `import` and `doctor` warn about the repository and name the reason, `skills list` marks its skills until it answers again, and in `--json` it is in `unavailableSources`. Only `add` and `update` of such a repository exit with code 1.
- `update <source>` no longer moves the other skill repositories to their newest commits.
- When `skills enable`, `disable`, `keep` and `remove`, `remove` and `update` change the hub but the sync after them fails, they show both what they changed and the error. Before, only the error was shown, as if nothing had changed. In `--json` the error is in `error`, next to the change.
- `remove` keeps the downloaded skills of a source until every agent is synced, so an agent is not left with broken links.
- `eject` disconnects the other agents when one of them cannot be disconnected. That one stays connected, `eject` names it and exits with code 1, and in `--json` it is in `failures`.
- Connecting an agent in the menu can be repeated after an error. Before, the agent was refused as already connected.
- With two profiles of one agent, a variable such as `CODEX_HOME` set for one of them no longer moves the other into the same folder. A target without a `home` uses the default one when the variable names a home that another target declares.
- A skill whose `SKILL.md` cannot be read no longer stops the search for the others. It stays linked, only without a description.

## [0.4.0] - 2026-12-25

### Added

- `agents-hub remote setup <url>` connects the hub to an existing git repository, and `agents-hub push` commits the hub's changes and sends them there, so the hub is backed up and can be used on another computer.
- Before sending, `push` looks for known kinds of secrets in the files and in every commit the server does not have yet. A secret stops the push: to a private repository it goes only after you confirm, to a public one never.
- `push` checks each time who can see the repository. A public one needs the repository name typed in a terminal or `--allow-public`, and one that cannot be checked needs the name or `--allow-unverified`. The answer is remembered for that address on this computer and asked again when a private repository becomes public. If the check fails, for example without a network, nothing is sent.
- `push` warns when the repository already has a branch with other content, in case the address is wrong.
- `push` never sends `.hub/` and `agents-hub.local.yaml`, and restores their lines in `.gitignore`.
- `agents-hub settings autosync on|off` turns automatic sync on or off for this computer, and so do the menu and the setup wizard. On Windows (Task Scheduler, without a window) and Linux (a systemd user service) it runs `watch` in the background, starts it when you log in and again after a crash. On macOS and on Linux without systemd only hooks sync for now.
- `status` shows whether autosync is on, set to start with the system and running (`autosync` in `status --json`), and `doctor` says what to do when it is not.
- `agents-hub watch` keeps running in a terminal and syncs after every change in the hub's folders and the agents' skill folders, so a skill installed into one agent reaches the others on its own. Only one runs on a computer, it waits until changes settle, pauses after failures, and stops when autosync is turned off or agents-hub is updated.
- `sync --json` lists new skills that may still be copying in `waiting` of every agent.
- `sync` collects skills you install into one agent: it copies a new skill folder into the hub and links it into every agent, with the original kept in backups. A different skill with the same name is never overwritten; links, git clones and folders with a `.env` file stay where they are. Turn it off with `sync.collect: false`.
- `skills list` shows where every skill lives and why: shared by all agents, only in one agent, same name with different content, or disabled. Skills only an agent has are listed with the reason, for example that the next sync will share them or that they are links. `skills list --json` has the same in `group`, `reason` and `copies`.
- `skills keep <name> --from <hub|agent>` settles a skill with different content: every agent gets the chosen one, the rest goes to backups.
- The menu has an Agents entry: it shows which agents the hub manages and which it found but does not manage, connects one after showing the plan, and disconnects one, leaving it working copies.
- `status` ends with a one-line count of these groups, and `status --json` lists the skills in `workspaces`.
- Settings of this computer, kept outside the hub in the tool's config folder: `agents-hub settings` shows them, `agents-hub settings debug on|off` switches debug mode, and the menu has a Settings entry. Debug mode lists the skills agents ship themselves in `skills list` and prints the detailed log.

### Changed

- The autosync setting of a computer replaces `sync.auto` in `agents-hub.yaml`. Until you choose on a computer, `sync.auto` works there as before.
- `eject` turns autosync off when it disconnects the last agent, so nothing links it back.
- A command that finds the hub busy with a sync waits up to 5 seconds for it instead of failing at once.
- `skills remove` moves the skill's hub folder to backups instead of deleting it. Agents' own folders with the same name go to backups too, because the next sync would bring the skill back; this needs a confirmation (`--yes` without a terminal). Links, git clones and folders with a `.env` file stay with the agent and are reported.
- When two agents have different new skills with one name, `sync` and `import` take neither and say so. They used to take the first agent's copy, and `import` wrongly said that the hub already had the skill. The setup wizard still asks which one to keep.
- The setup wizard puts the skills and instructions of all chosen agents together. It asks only when a skill has different versions: which one every agent should use. The others go to backups, including the hub's own version. `import --json` lists such skills in `conflicts`.
- `import` and the setup wizard leave out instruction sections the hub already has word for word under the same heading. A section with the same heading and a different text is kept and reported, because agents will read both.
- `import` and the setup wizard no longer take skill folders that are links, git clones or hold a `.env` file, and say why. Collection during `sync` already worked this way.
- A skill folder in an agent that is identical to the hub's is replaced with a link after a backup, instead of being reported as a foreign folder.
- Skills agents ship themselves (Codex `.system`, Claude `synced`) are left entirely to the agent: the skills library, `skills list` and the setup wizard no longer show them.
- Sync does not link a hub skill into an agent that ships a skill with the same name, so the agent does not show it twice; `status` and `doctor` say so.
- The menu entry Manage skills is now Skills library. It has the same groups as `skills list`, tells why a skill is not shared, and offers what can be done with it: sync, choose which content to keep, disable, enable or remove. Integrated skills such as `agents-hub` come first in the accent color.
- `init` adds a `.gitattributes` file to the hub if there is none, so git keeps line endings as they are. With `core.autocrlf` a clone on another computer used to get different bytes, and the same skill looked like a different one.
- The menu asks before it removes a source, and the list of sources has a Back entry.
- The setup wizard counts skills for every agent instead of printing a line for each, so its questions stay on the screen. `sync --dry-run` still names every skill.
- `eject` ends with one line for every agent, saying what it keeps. Entries that need attention are still named, and `eject --dry-run` lists every change.
- `sync --dry-run` and `update --dry-run` in a terminal say that nothing changed instead of "Sync complete" and "Update complete".

### Removed

- The setup wizard no longer offers to follow one agent as the reference, which left the other agents' skills out of the hub.
- `skills share` and the menu's "Share with all agents": the agent rewrites its own skills, so a copy in the hub went stale and the agent showed the skill twice. To share one anyway, copy it into the hub's `skills/` folder; it then becomes your own skill.

### Fixed

- A warning during a sync in a terminal no longer sticks to the progress line.
- Removing a skill that a workspace lists by name in `skills: [...]` drops it from the list. The next sync used to stop with an error.
- `import` compares an agent's skill with every skill of the hub, also those from connected repositories. A different copy in an agent used to get into the hub's `skills/` folder unasked and replace the repository's version for all agents.
- `import` no longer takes the hub's own skills for the agent's when the agent's whole `skills` folder is a link into the hub. The next sync used to replace such a skill in the hub with a link to itself, leaving it only in backups.
- When a crashed run left its lock behind, two commands started at the same moment could both take it over and change the hub together. Only one does now, the other reports that the hub is busy.
- `init` on an existing hub no longer creates `instructions/AGENTS.md` when you renamed or removed it.
- Downloading connected repositories respects your git sign-in variables, such as `GIT_SSH_COMMAND` and `GIT_ASKPASS`, and `GIT_CONFIG_GLOBAL`, `GIT_SSL_*` and `GIT_PROXY_COMMAND`. They used to be ignored.

## [0.3.0] - 2026-12-19

### Added

- Gemini CLI, GitHub Copilot CLI and OpenCode adapters support instruction and skill sync, import and automatic discovery during setup.
- A setup wizard on the first run of `agents-hub`: pick the hub folder and agents, optionally create a git repository, collect what the agents already have (merge all agents or follow one as the reference), then review and apply the plan.
- The built-in `agents-hub` skill teaches agents to manage the hub through the CLI. Turn it on in the wizard or with `sources.builtin: [agents-hub]` in the config; sync keeps its copy in step with the installed version.
- Skills that agents ship themselves (Codex `.system`, Claude desktop `skills/synced`) are listed in a separate "built into <target>" group in `skills list` and the Manage skills menu, and the setup wizard mentions them. Each one is marked with its agent in the agent's color. `skills share <name> [--from <target>]` copies one into the hub so every agent gets it.

### Changed

- `agents-hub init` without a folder opens the setup wizard in a terminal. With a folder, `--json` or `--no-interactive` it works as before.

### Fixed

- `status` says that no agents are connected instead of printing nothing.
- Removing the last built-in skill drops the empty `builtin` list from the config.

## [0.2.0] - 2026-12-18

### Added

- Published on npm as `@alvasin/agents-hub` under the MIT license; the command stays `agents-hub`.
- The interactive menu shows a short description next to the focused item.
- Search results show skill descriptions and an interactive details card with options to install or open the source.
- `skills list`, `skills enable`, `skills disable` and `skills remove` show, switch off and remove hub skills per workspace.
- The interactive menu has a Manage skills item to disable, enable or remove a skill.

## [0.1.0] - 2026-12-16

### Added

- An interactive main menu for common commands when agents-hub is run without a command.
- Interactive spinners and framed summaries for add, update, sync and search.
- Interactive prompts for missing arguments and skill installation from search results; use `--no-interactive` to disable them.
- Colored terminal output: target names, changes, warnings and errors stand out. Color is used only in a color terminal; `NO_COLOR` turns it off and `FORCE_COLOR` turns it on.
- `eject [--target <ids...>] [--dry-run]` makes agents independent of the hub by keeping standalone instructions and skill copies, removing hub hooks, and forgetting the ejected targets.

- Project scaffold: TypeScript, tsup, vitest, Biome, CI on Windows and Linux.
- `agents-hub --version` and `--help`.
- Adapters for Claude Code (`CLAUDE.md` with `@` imports) and Codex (composed `AGENTS.md`), skills linked into each agent home.
- `sync` (`--dry-run`, `--target`, `--quiet`), `status` and `doctor` commands; global `--hub`, `--json`, `--verbose`.
- `init [dir]` creates a hub or registers an existing one, and installs git hooks that run `sync` after a pull or checkout; `sync.auto: false` turns them off.
- `agents-shared` target links skills into the cross-agent `~/.agents/skills`; Codex option `skillsLocation: home | shared` picks where its skills go, and `doctor` warns about the deprecated Codex home folder, duplicates and a missing shared target.
- `import` (also run by `init`, skip with `--no-import`) copies instructions and skills the agents already have into the hub; links into another folder and `@` imports become real copies, and the next `sync` backs up the originals and replaces them with links.
- Remote skill sources: `sources.remote` takes `github: owner/repo` or any `git:` URL, with optional `ref`, `path` and a `skills` filter. `sync` downloads each source at the commit pinned in `agents-hub.lock` (written on first download, meant to be committed); if a source cannot be downloaded, nothing is changed. Hooks, dry runs, `status` and `doctor` never go online.
- `add <source> [--ref] [--path] [--skills]`, `update [source] [--dry-run]` and `remove <source>` manage remote sources. `update` is the only command that moves a source to a newer commit and lists added, changed and removed skills; a failed `add` leaves the config as it was.
- `search <query...> [--provider skills.sh|github] [--page <n>]` finds skills in the skills.sh catalog, 10 per page, and prints the `add` command for each; skills the hub already takes are marked as installed. When skills.sh is unavailable, it searches GitHub with a token from `GITHUB_TOKEN` or `gh auth token`.
- Claude Code target adds a `SessionStart` hook to `settings.json` that runs `agents-hub sync --auto --quiet` when a session starts; the rest of the file is kept, it is backed up before the first change, and the hook is removed when `sync.auto` is turned off.
- The hub is found through `--hub`, `AGENTS_HUB_DIR` or the path saved by `init`.

### Fixed

- The Claude Code `SessionStart` hook now asks Claude Code to re-scan skills after `sync`, so skills changed at session start are available from the first prompt. The hook installed by an older version is replaced on the next `sync`.

[Unreleased]: https://github.com/alvasin/agents-hub/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/alvasin/agents-hub/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/alvasin/agents-hub/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/alvasin/agents-hub/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/alvasin/agents-hub/releases/tag/v0.1.0
