# Copilot Jupyter

This repository ships a GitHub Copilot Desktop canvas. A person reviews the source and decides which cells run.

## Start here

Read [README.md](README.md) for setup and [docs/architecture.md](docs/architecture.md) for the data flow. Use Node 24+ and uv. Run from the repo root.

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:kernel
```

The live tests start local Python processes and may download locked packages. `npm run preview` serves the same panel on a private loopback URL and leaves it for the user to open. `npm run install:local` writes to Copilot's user directories. Use a temporary COPILOT_HOME to test installation. Keep automated checks independent of personal Copilot sessions.

## Change map

- `plugin.json`, `.github/plugin/marketplace.json`, `com.github.copilot/extensions/jupyter/extension.mjs` control discovery and host startup.
- `skills/notebook/SKILL.md` instructs the chat agent. Maintain the contract with `src/canvas.mjs` and its SDK test.
- `src/server.mjs` owns the private HTTP and WebSocket proxy. `src/notebook.mjs` validates drafts and creates files without overwriting existing work.
- `src/kernel.mjs` launches `src/kernel.py`, which embeds the official Notebook 7 server. After a dependency change run `uv lock --no-config --script src/kernel.py` and review the lock diff.
- `panel/` contains a responsive launcher and `bridge.mjs` for the live shared model. Leave editing, execution, rendering and autosave to Jupyter. Tests use a simulated DOM, the SDK and Jupyter document model. `tests/integration/` exercises the actual server and kernel.

## Invariants

- Opening, importing, appending and editing must never start Python. The only agent action appends drafts. Require explicit panel execution of the exact reviewed source. Stop a batch at the first error.
- Keep the kernel and session scoped to the canvas instance. Close the worker and loopback server on disposal. Treat code, Markdown, filenames and all kernel output as untrusted. Never use raw HTML for rendering.
- Keep source and results local until an explicit user action. Do not log capability URLs, source, output or credentials. Avoid runtime npm dependencies and CDNs. The host supplies the SDK.
- Tests must not run imported user notebooks. Use synthetic fixtures. Explain any skipped checks, especially manual Desktop validation.

## Complete every iteration

The owner authorizes committing and pushing completed, verified work to `origin/main` by default. Unless the owner requests otherwise, follow these steps for every change, including documentation and instructions.

1. Advance the plugin version by at least one patch from the last published version. Synchronize `package.json`, both root entries in `package-lock.json`, `plugin.json` and `.github/plugin/marketplace.json`. Prepend a short, accurate summary to `CHANGELOG.md`.
2. Review the diff and run the checks above. Fix failures before publishing. Leave manual Desktop checks to the owner unless explicitly asked to operate the UI.
3. Fetch `origin/main`, commit the iteration and integrate it into `main`. Preserve other worktrees and unrelated work. Repeat checks if integration changes the tested content. Push to `origin/main` without force. A local commit or a feature branch alone leaves the task unfinished.
4. Verify the remote `main` commit against the tested commit. Report the version, commit, checks and pending manual verification. If blocked, report the specific blocker.

Tags, GitHub Releases and installation in the owner's Copilot profile require separate instructions.
