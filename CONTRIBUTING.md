# Contributing

Thanks for wanting to help. FlightDirector is a small project with firm rules about what the app may do on your machine, so please read this page before you open a pull request. Everyone taking part in issues, discussions, and pull requests follows the [code of conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs:** open an issue with the bug report form first, unless the fix is small and obvious. See [SUPPORT.md](SUPPORT.md).
- **Features:** open an issue with the feature request form, or start a thread in Discussions, before writing code. A change that does not fit the spec is unlikely to be merged, however good the code is.
- **Security problems:** never in an issue or pull request. Follow [SECURITY.md](SECURITY.md).

Read [`docs/SPEC.md`](docs/SPEC.md) before any change that is more than a typo. It says what the app does and, as importantly, what it must never do.

## Set up

You need Windows 10 or 11, Node 22.22.2 or later on 22, 24.15 or later on 24, or 26 and up (as `engines` in `package.json` says; CI runs `pnpm verify` on all three), pnpm (the version in `packageManager` in `package.json`, through Corepack), and Git for Windows. The repo must live on NTFS or ReFS: pnpm workspaces need symlinks and junctions.

Node 22 and 24 ship Corepack; Node 25 and later do not, so install it first there:

```powershell
npm install -g corepack   # Node 25 and later only
corepack enable           # then pnpm is the version package.json names
pnpm install
winget install Gitleaks.Gitleaks   # the pre-push hook scans what you push for secrets
pnpm hooks:install   # once per clone: a pre-push hook runs gitleaks on the commits you push, then pnpm verify
pnpm dev             # daemon, UI, and Electron; $env:FD_PROFILE='dev' keeps its data apart from the installed app
```

`pnpm demo` (after `pnpm build`) runs an isolated copy with demo repos and a stand-in `claude`, so you can try a change without your own flights.

## The rules a change must keep

The full list is in [`CLAUDE.md`](CLAUDE.md) and the spec. The ones contributors trip over most:

- **The daemon is the source of truth.** The UI shows daemon state and sends intents; flight state never lives only in the page.
- **Closing the window never stops flights.** Only Quit does.
- **No arbitrary command execution.** The daemon spawns `claude`, writes to existing terminals, and runs fixed read-only `git` and `gh` queries as argument arrays, never shell strings. Its few writes (worktrees, a clone into a new folder, a mission's landing and the clean-up of its branches, the Files view editor's saves, and its own logs) are listed in the spec. A change that adds a command, a git write, or a file write needs the spec and `CLAUDE.md` changed in the same pull request, with the reason.
- **Messages between the daemon and the UI** are zod schemas in `packages/shared`, validated on both sides.
- **The user's Claude settings are never modified.** Hooks reach a flight through a generated settings file, which never holds a token.
- **Red means "needs you"** and nothing else. The brand is in [`docs/BRAND.md`](docs/BRAND.md).

## Code

- TypeScript strict, ESM, pnpm workspaces. Use `node:path` for paths and test with drive letters and spaces.
- Biome formats and lints (`pnpm format`, `pnpm lint`). Vitest tests (`pnpm test`, from the repo root).
- Keep it small: no speculative abstractions, no refactors the change does not need, and no new dependency without a reason in the pull request.
- Prefer small pure functions in the daemon, with unit tests. Tests must never need a real `claude` or `gh`: inject a fake terminal, as `packages/daemon/src/flights.test.ts` does.
- UI text and docs are plain and direct, with no emojis and no em dashes, and use the spec's words: flight, launch, board, Houston, constellation, Flight Director, mission, member, Assistant.

## Dependencies

Dependencies are updated by hand, on `main`. `pnpm update-app` checks before each release, and so do the Release workflow and the Dependency review workflow (on every pull request, on pushes to `main` that change the dependencies, and daily), all through `scripts/audit-gate.mjs`: it stops on a `pnpm audit` advisory that has not been checked. `pnpm update-app` also lists `pnpm outdated -r` for the next round of updates (Electron security releases come every week or two). These advisories are checked and accepted, in `scripts/audit-check.mjs`, because the code they need is never reached. Each one is accepted only on the dependency path it was checked on (`apps__ui>monaco-editor>` for DOMPurify, `.>electron-builder>` for glob and semver): the same advisory on any other path stops the release again.

The actions the workflows use are pinned by commit SHA with the version in a comment (`uses: actions/checkout@<sha> # v7.0.1`). The Dependency review workflow also runs `scripts/actions-check.mjs` daily and when a workflow changes on `main`: it fails when a pin no longer matches its version comment or a published advisory covers it, and lists newer releases as warnings. Update an action by hand, with both the new SHA and its comment.

| Advisory            | Package                        | Why it is accepted                                    |
| ------------------- | ------------------------------ | ----------------------------------------------------- |
| GHSA-hrxw-jjj6-2g2j | dompurify (in monaco-editor)   | Needs `SAFE_FOR_TEMPLATES`, which Monaco never sets   |
| GHSA-qm7q-q8h9-jg8q | dompurify (in monaco-editor)   | Needs `SAFE_FOR_TEMPLATES`, which Monaco never sets   |
| GHSA-c6wh-w8c3-cv3g | glob (in electron-builder)     | Build time only, on the repo's own paths              |
| GHSA-rfgr-cjwv-66j6 | semver (in electron-builder)   | Build time only, on the repo's own manifests' ranges  |

Take the fixed versions when Monaco and electron-builder ship them, and remove the entries then.

## Pull requests

- Run `pnpm verify` (lint, a check for personal details, typecheck, tests, and build; examples use `example.com` addresses and the fictional user Jane) and make sure it passes.
- One logical change per pull request, with a conventional commit subject (`feat:`, `fix:`, `docs:`, `test:`, `refactor:`, `chore:`).
- Add user-facing changes to `CHANGELOG.md` under **Unreleased**.
- Say what you changed, why, and how you checked it. For a change you can see, add a before and after screenshot that shows nothing private.

## Licence

FlightDirector is source-available under the [PolyForm Strict License 1.0.0](LICENSE.md). That licence alone does not allow changes, so `LICENSE.md` adds a permission (beside the one for using it as a tool at work): you may change the code, and fork the repository on GitHub, only to send those changes here as a pull request or issue.

By sending a contribution, you confirm that you wrote it or otherwise have the right to give it, and you grant the licensor a perpetual, worldwide, irrevocable, royalty-free licence to use, change, sublicense, and distribute it, under these or any other terms. You keep your own copyright in it. Contributions are credited in the git history.

Do not send code copied from elsewhere unless its licence allows this; say where it came from in the pull request.
