<div align="center">

# agents-hub

**One folder for all your AI agents.**
Write your instructions and skills once, and every agent on your machine picks them up.

<a href="https://github.com/alvasin"><img src="https://github.com/alvasin.png?size=64" width="28" height="28" alt="" align="center"></a>&nbsp; Made by <a href="https://github.com/alvasin"><b>@alvasin</b></a>

[![npm](https://img.shields.io/npm/v/@alvasin/agents-hub?logo=npm&color=cb3837)](https://www.npmjs.com/package/@alvasin/agents-hub)
[![CI](https://github.com/alvasin/agents-hub/actions/workflows/ci.yml/badge.svg)](https://github.com/alvasin/agents-hub/actions/workflows/ci.yml)
![Node](https://img.shields.io/badge/node-22.18%2B%20%7C%2024.11%2B-339933?logo=node.js&logoColor=white)
![Platforms](https://img.shields.io/badge/platforms-Windows%20%7C%20macOS%20%7C%20Linux-0f766e)
![Status](https://img.shields.io/badge/status-beta-d97706)
[![License](https://img.shields.io/badge/license-MIT-blue)](LICENSE)

[Quick start](#quick-start) · [How it works](#how-it-works) · [Commands](#commands) · [Config](#config) · [Leaving](#leaving-the-hub)

</div>

Claude Code reads `CLAUDE.md` and `~/.claude/skills`. Codex reads `AGENTS.md` and `~/.codex/skills`. Gemini CLI, Copilot CLI and OpenCode each have their own files too. If you use more than one, you keep several copies of the same rules, and they drift apart.

agents-hub keeps one copy in a folder you own, usually a git repository, and links it into each agent. Edit a skill in the hub and every agent sees the change right away.

> [!NOTE]
> agents-hub is in beta. It supports Claude Code, Codex, Gemini CLI, GitHub Copilot CLI and OpenCode today. More agents are on the [roadmap](#roadmap).

## Highlights

- Instructions and skills live in the hub, and agents get links (junctions on Windows, so no admin rights needed).
- `--dry-run` shows the plan before anything changes. Files the hub did not create are left alone, or backed up before they are replaced.
- Find skills on [skills.sh](https://skills.sh) or GitHub, add a repository, and pin it to an exact commit in a lock file.
- Git hooks in the hub and a Claude Code session hook run `sync` for you.
- Autosync runs `sync` after every change: in the background on Windows and Linux, or with `watch` in a terminal.
- A skill you install into one agent reaches the others: the next `sync` copies it into the hub.
- `push` saves the hub to your own git repository, after checking it for secrets and for who can see the repository.
- `init --from <url>` connects the same hub on another computer.
- `eject` turns every link back into a plain copy.
- The first run opens a setup wizard: it finds your agents, collects what they already have into the hub, and shows the plan before applying it.
- The optional `agents-hub` skill teaches your agents to manage the hub themselves through the CLI.
- Run `agents-hub` with no command for an interactive menu. Commands ask for what is missing, and `search` lets you pick a skill to install with the arrow keys.

## Quick start

Install [the npm package](https://www.npmjs.com/package/@alvasin/agents-hub) (Node.js 22.18 or newer):

```sh
npm install -g @alvasin/agents-hub
```

The command is `agents-hub`.

Run it once to set up:

```sh
agents-hub
```

The setup wizard asks whether you already have a hub on another computer, where to keep the hub and which agents it manages. Then it puts the skills and instructions of all these agents together, so every agent gets everything. If a skill differs between agents, it asks which version to keep; the others go to backups. It can also add the `agents-hub` skill, so your agents can find and add skills for you. Before anything changes, it shows the plan and waits for your yes, and your current files are backed up.

If you have a hub on another computer, see [Another computer](#another-computer).

For scripts, or to skip the wizard, create the hub directly and apply it yourself:

```sh
agents-hub init ~/agents-hub
agents-hub sync --dry-run
agents-hub sync
```

Your agents now read from the hub. To check on them later:

```sh
agents-hub status
agents-hub doctor
```

## How it works

```mermaid
flowchart LR
  subgraph hub["Your hub (a git repo)"]
    I["instructions/AGENTS.md"]
    S["skills/"]
    R["remote sources<br/>(pinned in a lock file)"]
  end
  hub -- "agents-hub sync" --> C["Claude Code<br/>CLAUDE.md · skills"]
  hub -- "agents-hub sync" --> X["Codex<br/>AGENTS.md · skills"]
  hub -- "agents-hub sync" --> G["Gemini CLI<br/>GEMINI.md · skills"]
  hub -- "agents-hub sync" --> P["Copilot CLI<br/>copilot-instructions.md · skills"]
  hub -- "agents-hub sync" --> O["OpenCode<br/>AGENTS.md · skills"]
```

The hub folder looks like this:

```text
agents-hub/
├── instructions/
│   └── AGENTS.md            # your rules for every agent
├── skills/
│   └── my-skill/SKILL.md    # your own skills
├── agents-hub.yaml          # workspaces and agents, committed
├── agents-hub.local.yaml    # machine-specific settings, git-ignored
└── .hub/                    # downloaded sources, backups, manifest, git-ignored
```

`sync` works out what each agent should have, compares it with what is there, and changes only the difference. It records everything it writes in a manifest, so it can update or remove its own files later and never touch yours.

## Commands

| Command           | What it does                                                         |
| ----------------- | -------------------------------------------------------------------- |
| `init [dir]`      | Create, register or clone (`--from`) a hub and remember its folder   |
| `import`          | Copy instructions and skills the agents already have into the hub    |
| `sync`            | Connect instructions and skills from the hub to every agent          |
| `watch`           | Keep running and sync after every change                             |
| `status`          | Show what is connected and what is waiting for sync                  |
| `doctor`          | Check the hub, its config and every agent                            |
| `search <query>`  | Find skills on skills.sh, or on GitHub when it is unavailable        |
| `add <source>`    | Add a skill repository and connect its skills                        |
| `update [source]` | Move skill repositories to their newest commit and show what changed |
| `remove <source>` | Remove a skill repository and disconnect its skills                  |
| `skills <action>` | List, enable, disable, keep or remove skills in a workspace          |
| `plugins sync`    | Install missing plugins from the hub's list into the agents          |
| `remote setup`    | Connect the hub to an existing git repository                        |
| `push`            | Check the hub for secrets, commit it and send it to that repository  |
| `pull`            | Get the changes of another computer from it and sync the agents      |
| `settings`        | Show or change this computer's settings, such as autosync            |
| `eject`           | Make agents independent of the hub                                   |

`sync`, `import`, `update`, `eject`, `plugins sync`, `remote setup`, `push` and `pull` take `--dry-run`, and every command takes `--json` for scripts. Run `agents-hub <command> --help` for all options.

In a terminal, `agents-hub` with no command opens a menu, and a command without its argument asks for it. `--no-interactive`, `--json`, CI and pipes turn the prompts off.

### Where every skill lives

`agents-hub skills list` groups skills by who has them and gives the reason when a skill is not shared:

```
Shared by all agents (2)
  pdf  local  Work with PDF files
  seo  addyosmani/web-quality-skills  Optimize for search engines

Only in codex (1)
  notes  new, shared with every agent after the next sync

Same name, different content (1)
  review  local  Review a change
    claude-code: has its own folder with different content
```

The menu of `agents-hub` has the same groups under Skills library, where you can open a skill, read why it is not shared, and disable, enable or remove it.

When the content differs, choose whose to keep: `agents-hub skills keep review --from claude-code`, or `--from hub`. Every agent gets it, and the rest goes to `.hub/backups`.

Disabled skills get a group of their own, and `status` ends with a one-line count.

`agents-hub skills remove <name>` takes a skill away from the hub and every agent. The hub folder of your own skill goes to `.hub/backups`, and so do agents' own folders with the same name: otherwise the next sync would bring the skill back. Links, git clones and folders with a `.env` file stay with the agent, and the command lists them.

### Finding and adding skills

```sh
agents-hub search seo        # in a terminal, pick a result to install it
agents-hub add addyosmani/web-quality-skills --skills seo
```

`add` downloads the repository into `.hub/sources`, pins the commit in `agents-hub.lock`, and links the chosen skills into your agents. `update` shows which skills were added, changed or removed before you commit to a new version.

If a repository cannot be reached, everything else is still synced. The version downloaded earlier stays in use, or, if there is none, the links to its skills are left as they are. This is a warning, not an error: `sync` names the repository, and `skills list` marks its skills until it answers again. You do not have to remove it, even if it is gone for good. Only `add` and `update` of such a repository exit with code 1.

New skills from your agents are still collected meanwhile, and `import` works too. If the repository later turns out to have a skill with the same name, yours stays in use and `sync` says so.

### Skills that come with an agent

Agents ship skills of their own: Codex keeps them in `~/.codex/skills/.system`, and the Claude desktop app syncs claude.ai skills into `~/.claude/skills/synced`. They belong to the agent, which rewrites them on its own (Codex does it on every start), so the hub leaves them alone: `import` skips them, the skills library and `skills list` do not show them, and nothing can share or disable them. If the hub has a skill with the same name, sync leaves that agent its own copy and `status` says so.

### Skills you install into one agent

Install a skill the way you are used to, for example with Codex `skill-installer`, which writes to `~/.codex/skills/<name>`. The next `sync` copies it into the hub's `skills/` folder, backs up the original and links the skill into every agent. `sync --dry-run` and `status` show what would be collected.

- If the hub already has a different skill with this name, both stay as they are and `sync` says so. The same goes for two agents with different new skills under one name: neither is collected, and `import` leaves them alone too.
- Links, git clones and folders with a `.env` file are not collected: another tool updates them, or they hold secrets that should not get into the hub's git repository. Only `.env` is checked here; `agents-hub push` looks for more kinds of secrets before it sends the hub. `import` and the setup wizard skip them too and say why.
- A skill the workspace excludes stays in its agent.
- An automatic run skips a folder that changed in the last few seconds, because it may still be copying; a later run takes it.

Set `sync.collect: false` in the config to turn this off.

### Plugins

List the plugins you use once, and install them into Claude Code and Codex on every computer with one command:

```yaml
plugins:
  marketplaces:
    claude-plugins-official: { github: anthropics/claude-plugins-official }
    team-tools: { git: https://gitlab.com/team/plugins.git }
  install:
    - figma@claude-plugins-official
    - review@team-tools
workspaces:
  personal:
    plugins: "*" # every plugin of the list
  work:
    plugins: [review@team-tools] # or { exclude: [...] }
```

```sh
agents-hub plugins sync --dry-run   # what is missing
agents-hub plugins sync
```

A workspace without `plugins` gets none, so personal plugins do not reach a work profile by accident.

The agents install plugins themselves: agents-hub runs `claude plugin` and `codex plugin` for every connected agent and its home folder, so both programs have to be on PATH. The name of a marketplace is the one its author gave it.

- Nothing is removed or updated. A plugin that is installed but not in the list is only reported.
- A marketplace name the agent already uses for another repository is an error; nothing is replaced.
- One failed plugin does not stop the others, and the command ends with code 1.
- An agent may use only a part of a plugin: Codex, for example, can leave out an MCP server, hooks or commands without a word. Check the plugin in the agent after installing.
- Codex runs hooks of a plugin only after you approve them in `/hooks`. Sign in to services inside the agent.
- Other agents are skipped for now. `sync` and autosync never touch plugins.

### Autosync

```sh
agents-hub settings autosync on    # or off
```

With autosync on, agents-hub watches the hub's folders and the skill folders of your agents, and runs `sync` about two seconds after the last change. The setup wizard asks about it, and the menu has it too. The choice belongs to this computer and does not travel with the hub.

- On Windows it runs in the background without a window. A Task Scheduler task of your user starts it when you sign in and again within five minutes if it stops. No admin rights are needed.
- On Linux it runs as a systemd service of your user: it starts when you log in and again within five minutes if it stops. The service remembers `PATH` and the agents' folder variables such as `CODEX_HOME`; turn autosync on again after you change them.
- On macOS, and on Linux without systemd, there is no background process yet: only the git hooks of the hub and the Claude Code session hook sync. For every change, keep `agents-hub watch` open in a terminal and stop it with Ctrl+C.
- `off` stops the background process, removes the task or service and takes the session hook out of the agent's settings. Disconnecting the last agent with `eject` turns autosync off too.
- `agents-hub status` shows whether it is on and running.

How it syncs:

- Only one watcher runs on a computer. A second one says so and exits.
- It takes a new skill once its files stop changing.
- After a failed sync it waits 1, then 5, then 30 minutes. It also syncs every 30 minutes in case the system lost an event.
- It never goes online.

What it did is in `.hub/logs`.

### Saving the hub to git

Create an empty **private** repository, connect it once, and push whenever you want to save the hub:

```sh
agents-hub remote setup https://github.com/you/my-hub.git
agents-hub push --dry-run   # what would be sent
agents-hub push             # commit and send
```

git signs you in as usual: with Git Credential Manager, `gh auth login` or an ssh key. Put no password or token into the address. `push` sends the current branch. If the server has commits you do not have yet, your changes are committed on this computer but not sent: run `agents-hub pull` and push again.

Before anything leaves your computer, `push` checks:

- **Secrets**, in the files and in every commit the server does not have yet: private keys, tokens of GitHub, GitLab, Anthropic, OpenAI, AWS, Slack, Google and npm, passwords in URLs, and files such as `.env` or `*.pem`. It prints the file and the line, never the value. In a private repository you can confirm and send anyway; without a terminal, name each file with `--allow <path>`. To a public repository a secret is never sent.
- **Who can see the repository**, every time. For a public one you type its name to continue, or pass `--allow-public`. An ssh server without git over https cannot be checked, so you are asked the same once, or pass `--allow-unverified`. Your answer is kept in `.hub` for this address, and the question comes back if a private repository becomes public. If the check fails, nothing is sent.
- **Files of this computer**: `.hub/` and `agents-hub.local.yaml` are never sent. Nested git clones are left out with a warning.

The check knows common kinds of secrets, not all of them, so look at the list before you push. It does not use the proxy from your git settings; behind a proxy, set `HTTPS_PROXY` and `NODE_USE_ENV_PROXY=1`.

#### Another computer

After the first push, connect the same hub on another computer. Run `agents-hub` there and answer that you already have a hub, or use commands:

```sh
agents-hub init --from https://github.com/you/my-hub.git
agents-hub sync --dry-run
agents-hub sync
```

The hub is cloned into `~/agents-hub`; to choose another empty folder, use `agents-hub init <dir> --from <url>`. The skills and instructions that the agents of this computer already have are copied into the hub, `--no-import` leaves them out. The agents change only when you run `sync`.

If the repository cannot be cloned or is not a hub, nothing is left on the disk. If this computer already uses a hub, run `agents-hub eject` first.

From then on, get what the other computer pushed:

```sh
agents-hub pull --dry-run   # what would come
agents-hub pull             # get it and sync the agents
```

- Changes made on both computers are merged. If they conflict, the merge is cancelled, the hub stays as it was and `pull` names the files.
- Uncommitted changes are never overwritten. When they are in the way, `pull` stops and names them: `agents-hub push` commits them, then pull again.
- With autosync off, `pull` changes only the hub and leaves the agents to `agents-hub sync`.

### Settings

Preferences of this computer live outside the hub, in `settings.json` in the tool's config folder (`%APPDATA%\agents-hub` on Windows, `~/.config/agents-hub` elsewhere), so they do not travel with the hub's git repository. Change them in the menu under Settings or with a command:

```sh
agents-hub settings               # show them
agents-hub settings autosync on   # sync by itself, see Autosync
agents-hub settings debug on      # skills list shows agent skills; the detailed log goes to the terminal
```

## Config

`init` writes a starter `agents-hub.yaml`:

```yaml
version: 1
workspaces:
  personal:
    instructions: [instructions/AGENTS.md]
targets:
  - { agent: claude-code, workspace: personal }
  - { agent: codex, workspace: personal }
sync:
  auto: true
  collect: true
```

A **workspace** is a set of instructions, skills and plugins. A **target** connects one agent to one workspace.

The defaults differ: a workspace without `skills` gets every skill, and a workspace without `plugins` gets no plugins.

To connect an agent you installed later, run `agents-hub` and open Agents. It lists the agents the hub manages and those it found on this computer. Before connecting, it shows what the agent gets and which of its skills every agent will get, and asks about skills with different content. Nothing changes until you confirm.

<details>
<summary><b>Full config reference</b></summary>

```yaml
version: 1

sources:
  local: [skills] # folders with your own skills
  remote:
    - github: addyosmani/agent-skills
    - github: owner/repo
      ref: v2 # branch or tag, default branch if omitted
      path: skills # folder inside the repository
      skills: [one, two] # take only these skills
    - git: https://gitlab.com/team/skills.git
  builtin: [agents-hub] # skills shipped with agents-hub

plugins: # installed by "plugins sync"
  marketplaces:
    claude-plugins-official: { github: anthropics/claude-plugins-official }
  install: [figma@claude-plugins-official]

workspaces:
  personal:
    instructions: [instructions/AGENTS.md]
    skills: "*" # all skills (default)
    plugins: "*" # all plugins; none by default
  work:
    instructions: [instructions/AGENTS.md, instructions/work.md]
    skills: { exclude: [personal-notes] }

targets:
  - { agent: claude-code, workspace: personal }
  - { id: codex-work, agent: codex, workspace: work }

sync:
  auto: true # used only on computers where autosync was never turned on or off
  collect: true # take skills installed into one agent and share them with all
```

Settings that differ between machines go to `agents-hub.local.yaml`, which is not committed. For example, a second Codex account with its own home folder:

```yaml
targets:
  - { id: codex-work, agent: codex, workspace: work, home: ~/.codex-work }
```

</details>

<details>
<summary><b>MCP servers</b></summary>

Describe a server once in `agents-hub.local.yaml`, and `sync` adds it to Claude Code, Codex, Gemini CLI, Copilot CLI and OpenCode.

```yaml
mcp:
  github:
    command: npx
    args: ["-y", "@modelcontextprotocol/server-github"]
    env: { GITHUB_TOKEN: "${GITHUB_TOKEN}" }
  figma:
    url: https://mcp.figma.com/mcp
```

Write a token as `${NAME}`: the agent takes the value from its environment, and the token stays out of every config file. A remote server can also have `headers` and `type: sse`.

- A server you added to an agent yourself, or changed there, is left as it is; `status` tells you about it. If an agent already had exactly the same server, it stays there after you remove it from the hub.
- Codex passes a variable only under its own name and does not expand it in `args` and `url`. Such a server is not added to Codex, and `status` says why.
- OpenCode and Codex have no `type: sse`. For Gemini CLI and Copilot CLI, `$NAME` without braces in a value is also a variable, so a server with such text is not added there. Copilot CLI does not get a server with a variable in its `url` either.
- A running Gemini CLI may drop a new server from its settings when it saves them. The next `sync` puts it back.
- Claude Code servers are changed with `claude mcp`, so `claude` has to be on PATH. On Windows it has to be `claude.exe` from the native installer: the `claude.cmd` of an npm install cannot be started. After a change to a server you signed in to, Claude Code asks you to sign in again.
- `eject` leaves the servers with the agents.

</details>

<details>
<summary><b>Where the hub is found</b></summary>

Commands look for the hub in this order: the `--hub <dir>` option, the `AGENTS_HUB_DIR` environment variable, then the folder saved by `init`.

</details>

## Leaving the hub

```sh
agents-hub eject --dry-run
agents-hub eject
```

`eject` replaces every link with a real copy, writes instructions out as standalone files, and removes the hooks the hub installed. Your agents keep working exactly as before, just without the hub.

To disconnect a single agent, use Agents in the menu or `agents-hub eject --target codex`. The other agents stay connected.

Before you uninstall the package, run `agents-hub settings autosync off`: uninstalling does not remove the Task Scheduler task or the systemd service.

## Roadmap

- Workspaces you can launch an agent into, and switching between accounts
- More agents: Cursor, Windsurf and others
- Per-project instructions and skills

## Contributing

Bug reports and ideas are welcome in [issues](https://github.com/alvasin/agents-hub/issues). To work on the code, see [CONTRIBUTING.md](CONTRIBUTING.md).

```sh
pnpm install
pnpm dev --help
pnpm test
```

## License

[MIT](LICENSE)
