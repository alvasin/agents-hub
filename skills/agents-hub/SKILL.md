---

name: agents-hub
description: Manage the user's AI agent skills and shared instructions through the agents-hub CLI. Use when the user asks to find, add, enable, disable, update or remove a skill, to change instructions shared by their agents, or asks what skills are connected.
---

# agents-hub

The user keeps instructions and skills for all their AI agents in one folder, the hub.
The `agents-hub` CLI links them into each agent (Claude Code, Codex and others).
Change skills and instructions through the hub, never in an agent's own folder:
the next sync would replace or back up such edits.

## Look before you change

Read the live state first; do not rely on memory:

- `agents-hub status --json` — the hub folder, every agent, what waits for sync, and the skills of each workspace.
- `agents-hub skills list --json` — every skill, where it comes from, whether it is enabled, and its `group`: `shared`, `agent-only`, `different-content` or `disabled`. Entries with `origin: agent` are only in the agent named in `target`, and `reason` says why: `new` is shared by the next sync, `link`, `git-clone`, `secrets`, `excluded` and others stay there. `copies` of a hub skill are the agents that use something else than the hub's skill.
- The config is `agents-hub.yaml` in the hub folder: workspaces, their instructions and skill selection, remote sources.

## How a skill works

A skill is a folder with a `SKILL.md` file. Its frontmatter has `name` (the folder name) and
`description` (when to use it; agents read only this until the skill is needed).
The body holds the instructions; extra files sit next to it.
The user's own skills live in `skills/<name>/` inside the hub. Skills from GitHub come
from remote sources and are kept up to date by the CLI.

## Contract

1. Tell the user what you are about to change and wait for a clear yes.
2. Where a command has `--dry-run`, run it first and show the plan.
3. Change things only through the commands below or by editing files inside the hub.
4. After editing hub files by hand, run `agents-hub sync --dry-run`, show the plan, then `agents-hub sync`.
5. Never delete a skill folder yourself: use `agents-hub skills remove`.

## Commands

- Find skills: `agents-hub search <topic>`
- Add skills from GitHub: `agents-hub add owner/repo [--skills name...] [--path dir]`
- Update remote sources: `agents-hub update --dry-run`, then `agents-hub update`
  - A source marked as unavailable keeps working from its downloaded version: do not remove it unless the user asks
- Turn skills off or on: `agents-hub skills disable <name...>`, `agents-hub skills enable <name...>`
- Choose the content of a skill that differs (`different-content`): `agents-hub skills keep <name> --from <hub|agent>`. Ask the user whose to keep; the rest goes to backups
- Remove a skill: `agents-hub skills remove <name>` (`--yes` for a skill the user wrote, or when an agent has its own folder with this name). The folders go to backups; tell the user about the ones in `left`, which stay with the agent
- Remove a whole remote source: `agents-hub remove owner/repo`
- Install missing plugins into Claude Code and Codex: `agents-hub plugins sync --dry-run`, show the plan, wait for a yes, then `agents-hub plugins sync`. The list is `plugins` in `agents-hub.yaml` (`marketplaces` and `install`), and a workspace chooses from it with its own `plugins`: names, `"*"` for all or `{ exclude: [...] }`. Without this field it gets none. A plugin brings code of its author, so add one only when the user asked for it. Plugins in `notInList` are installed but not listed: tell the user, do not remove them
- Create a skill: write `skills/<name>/SKILL.md` in the hub, then sync
- Connect changes to the agents: `agents-hub sync --dry-run`, then `agents-hub sync`
- Sync on every change: autosync, a setting of the user's computer. `agents-hub status` shows whether it is on. Do not switch it yourself: suggest that the user runs `agents-hub settings autosync on` or `off`. Where there is no background process, `agents-hub watch` does the same in a terminal; it keeps running until it is stopped, so do not start it yourself either
- Check for problems: `agents-hub doctor`
- Save the hub to its git remote: `agents-hub push --dry-run`, show the user the files, the findings and who can see the repository, wait for a yes, then `agents-hub push`. When it stops at a secret or at a public or unchecked repository, tell the user what it found. Never add `--allow`, `--allow-public` or `--allow-unverified` on your own: only when the user asked for exactly that after seeing the warning
- Get the changes of another computer: `agents-hub pull --dry-run`, show the user the files, wait for a yes, then `agents-hub pull`. It also syncs the agents, unless autosync is off: then offer `agents-hub sync`. When it stops at `REMOTE_LOCAL_CHANGES` or `REMOTE_CONFLICT`, nothing has changed: name the files and ask the user what to keep. Never discard or overwrite changes in the hub to make the pull work
- Use the hub on another computer: the user runs `agents-hub init --from <url>` there, with the address of the hub's git repository, and then `agents-hub sync`. It sets up that computer, so explain it and leave it to the user

Add `--workspace <name>` when the hub has more than one workspace.

`sync` also collects skills: a new skill folder found in one agent (for example `~/.codex/skills/<name>`) is copied into the hub and linked into every agent; the original goes to backups. The dry run lists such skills as `collect skill <name>`. If the hub has a different skill with that name, or two agents have different ones, nothing is changed: ask the user which one to keep, then run `agents-hub skills keep`. `sync.collect: false` in the config turns this off.

MCP servers are described under `mcp` in `agents-hub.local.yaml` of the hub (`command`, `args`, `env`, or `url`, `type`, `headers`), and `sync` adds them to Claude Code, Codex, Gemini CLI, Copilot CLI and OpenCode. Write tokens only as `${NAME}`, never as a value. Do not change these servers in an agent's own config: sync would then leave them alone.

Skills an agent ships itself (Codex `skills/.system`, Claude `skills/synced`) belong to that agent: the agent rewrites them on its own, so the hub does not list, share or disable them. If the hub has a skill with the same name, sync leaves that agent its own copy.
