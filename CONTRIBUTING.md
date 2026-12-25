# Contributing

## Development

Requires Node.js `^22.18.0 || >=24.11.0` and pnpm 12.

```
pnpm install
pnpm hooks             # install git hooks once
pnpm dev <args>        # run the CLI from source
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm test:e2e           # run the built CLI in a temporary home (needs pnpm build)
```

Install the git hooks once with `pnpm hooks` (lefthook): before a commit Biome checks and fixes the staged files and `pnpm typecheck` runs, the commit message is checked by commitlint, and before a push `pnpm test` runs in parallel with `pnpm build` and `pnpm test:e2e`. CI runs the full set of checks on Linux and Windows. macOS is left out for now because its runners stay in the queue too long.

`pnpm lint` also guards the layers in `src/`: imports go one way, `cli → core → adapters / platform`, and one against that direction fails the check. Import cycles fail it too. The rules are `noRestrictedImports` and `noImportCycles` in `biome.json`.

### The agents-hub skill

`skills/agents-hub/SKILL.md` is shipped with the package and teaches AI agents to use the CLI. When a change adds, renames or removes a command or option, or changes behavior the skill describes, update the skill in the same pull request. `src/cli/agents-hub-skill.test.ts` checks that every command and option the skill mentions exists, and that every command is either described there or listed in `LEFT_OUT_COMMANDS` on purpose.

## Branches and pull requests

`main` is protected: every change lands through a pull request, and only after CI passes.

1. Create a branch from `main` named after the change type: `feat/core-skills`, `fix/broken-links`, `docs/pr-workflow`.
2. Commit in the format below; keep each commit one logical change.
3. Open a pull request to `main` describing what changed and how it was checked.
4. Merge with **Rebase and merge** (the only enabled method), so the commits land as they are and history stays linear. The branch is deleted after merge.

If the branch falls behind `main`, rebase it onto `main` before merging.

## Commit messages

```
<type>: <short lower-case title>;

- <optional detail>;
```

Types: `feat`, `fix`, `refactor`, `chore`, `build`, `ci`, `docs`, `perf`, `revert`, `style`, `test`.
Mark breaking changes with `!`: `feat!: renamed sync targets option;`.

## Versioning

The project follows [Semantic Versioning](https://semver.org): `MAJOR.MINOR.PATCH`.

| Change                                                    | Bump    |
| --------------------------------------------------------- | ------- |
| Bug fix without behavior change                           | `PATCH` |
| New command, flag, adapter or option, backward compatible | `MINOR` |
| Breaking change of the public contract                    | `MAJOR` |

Commit types map to bumps: `fix` → patch, `feat` → minor, `!` → major.

### Public contract

A change is breaking when it changes any of these incompatibly:

- the `agents-hub.yaml` / `agents-hub.local.yaml` format;
- the manifest and lock file formats;
- command names, flags and `--json` output;
- where and what the hub writes into agent folders.

The config format has its own `version` field. Changing it requires a migration or a clear error message.

### 0.x phase

Until `1.0.0` the project is in active development and any `MINOR` release may contain breaking changes.

- `0.1.0` — first usable release (MVP).
- `0.2.0`, `0.3.0`, … — new capabilities: workspaces, sessions, adapters.
- `1.0.0` — first public release; the config format becomes stable.

### Releasing

Versions are bumped manually:

1. Move entries from `Unreleased` in `CHANGELOG.md` to a new version section.
2. `pnpm version <patch|minor|major> --no-git-tag-version`.
3. Commit: `chore: released vX.Y.Z;`.
4. After the release commit is merged, tag it on `main` (`git tag vX.Y.Z`) and push the tag: `git push origin vX.Y.Z`.
5. The Release workflow checks that the tag matches `package.json`, runs the checks and publishes `@alvasin/agents-hub` to npm with provenance. It uses npm trusted publishing, so no npm token is stored in the repository. Then it creates the GitHub release for the tag with the notes from that version's `CHANGELOG.md` section.

## Changelog

`CHANGELOG.md` follows [Keep a Changelog](https://keepachangelog.com): sections `Added`, `Changed`, `Fixed`, `Removed`, with an `Unreleased` section on top. Add an entry with every user-visible change.
