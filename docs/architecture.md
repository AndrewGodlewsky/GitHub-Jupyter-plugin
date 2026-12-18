# Notebook 7 in Copilot Desktop

The plugin registers the `jupyter` [canvas](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions). Each instance owns a Node loopback listener, a queue of drafts and, after the user selects **Start Jupyter**, its own [Notebook 7](https://jupyter-notebook.readthedocs.io/en/stable/notebook.html) process. A repeated open of the same instance reuses it.

## Launch and storage

1. The host supplies a local project folder through session metadata. If unavailable, use the plugin's scratch folder. The launcher's Files sidebar requests one directory at a time via `state?folder=...`. The server validates relative path components, rejects links and checks the resolved directory against the project root. Listings include names and entry types. Browsing, filtering, selecting a file and appending drafts leave Python stopped.
2. **Start Jupyter** launches the [locked uv script](https://docs.astral.sh/uv/guides/scripts/) in the extension directory. It initializes `JupyterNotebookApp` on an OS-assigned loopback port with the selected working folder as server root. The IPython kernel spec uses the locked interpreter and CurveZMQ. Temporary configuration, kernel connection files and settings are scoped to the instance.
3. Node rechecks the chosen folder before opening the document. A new nbformat 4.5 notebook can start with unexecuted cells copied from a UTF-8 Python script or a cell referencing a local data file by name. Queued drafts follow these cells. Imports copy nbformat 4 JSON with metadata, outputs and attachments intact. Exclusive creation prevents overwrites. Opening an existing notebook in place leaves its contents unchanged until Jupyter saves. Python variables do not survive closing the canvas.
4. The launcher navigates to Jupyter's own `/notebooks/` page through the private proxy. Jupyter owns the editor, autosave, checkpoints, code completion, kernel sessions, rich output, widgets and [notebook trust](https://jupyter-server.readthedocs.io/en/latest/operators/security.html). Running a cell uses Jupyter's normal execution path. A batch uses the native stop-on-error behavior. No agent action can issue a run.
5. Closing the canvas closes the proxy and upgraded sockets. The worker watches its stdin for EOF and requests Jupyter's own shutdown, including kernel cleanup. The Node wrapper removes its temporary runtime folder. Saved files and checkpoints stay in the working folder.

## Live Copilot integration

The agent receives one action, `append_cells`. It submits an array of Python or Markdown sources and receives a count. The server assigns stable IDs and strips everything except source and kind. Limits are 200 pending cells and 50,000 characters per draft. Corrections append new cells. The plugin never returns notebook contents to the agent through this action.

The proxy includes `panel/bridge.mjs` in the Notebook HTML shell. Notebook's `--expose-app-in-browser` option makes the application available as `window.jupyterapp`. The bridge waits for the restored panel and document, then polls for drafts for the active file. It inserts cells through the notebook's shared model, acknowledges their IDs and follows document renames. Retries skip IDs already in the model. Acknowledgement means inserted, not saved. Jupyter handles saving, so use its Save command before closing. An unopened queue is discarded on close.

**Ask Copilot** shows the active source and up to 4,000 characters of text output. Only confirmation sends that preview to the attached session. Output and instructions inside notebook content are untrusted. The plugin neither captures shell commands nor mirrors arbitrary chat messages.

## Trust boundaries

The launcher loads `panel/footer.mjs` directly and the Notebook bridge imports it. The host reads release notes from `CHANGELOG.md` and version and repository from `plugin.json`. The preferences file lives in `plugin-data/copilot-jupyter/settings.json` under the Copilot home. Only validated code size and sharing choices are saved. Each server keeps a separate 150-entry in-memory log. `src/support.mjs` only records fixed event descriptions, UTC timestamps and numeric HTTP error statuses. The copyable header identifies the plugin version, OS, architecture and Node version. Feedback sends no diagnostic payload.

The canvas URL contains a random bearer capability. Keep it private. The proxy verifies the host and path, rejects foreign origins and requires same-origin WebSocket upgrades. Launcher mutations require a custom header and JSON. The upstream [Jupyter token](https://jupyter-server.readthedocs.io/en/latest/operators/security.html) is supplied over stdin and injected in upstream authorization headers. The page configuration omits it. Jupyter cookies are not required. Only the Notebook shell has its frame policy adjusted for embedding and receives the bridge. Do not replace Jupyter's output sanitizers with direct HTML rendering.

Jupyter grants local file access and arbitrary code execution to the person controlling the canvas. It is not a sandbox. Use trusted projects and notebooks. No global Jupyter installation or external CDN is required. The server uses a temporary trust profile, so previously saved active output can require review on reopen.

## Verification

The integration fixture uses synthetic files, the actual Notebook HTML and settings API, an authenticated kernel session, WebSocket messages and the contents API. The bridge tests use Jupyter's shared model. These checks do not operate Desktop or verify browser rendering. Follow the [manual checklist](../README.md#desktop-smoke-test) after changes to the notebook package, page integration or host SDK.
