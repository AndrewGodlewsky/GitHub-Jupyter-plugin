# Notebook lifecycle

The plugin registers a [canvas](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions) through the host extension SDK. A session can own several canvas instances. Each instance has a private loopback server, an in-memory notebook and at most one active Python kernel. A second open for the same instance reuses the server. Closing it discards the in-memory document and shuts down Python.

## From a prompt to cells

1. The notebook skill asks the host to open the canvas. The agent calls `append_cells` with an array of Python or Markdown sources. The handler validates the full batch and creates new IDs. Its response only reports how many cells were added and that none ran.
2. The server emits a revision number over server-sent events. The panel fetches the current snapshot, keeping unsaved textarea edits. Changes post to a capability-protected URL. A stale edit or run is rejected.
3. The user runs a single cell or a checked set. The first run shows a local execution warning and the working directory. The server matches submitted source to its stored cells and iterates only those cells in document order. The batch stops on an error or interrupt.
4. Node starts uv with a [locked standalone script](https://docs.astral.sh/uv/guides/scripts/) from the extension directory. The bridge launches the same environment's IPython kernel in the selected local working directory. A custom kernel spec avoids a project-selected interpreter. The kernel uses CurveZMQ. Python stdin is reserved for the bridge's JSON messages.
5. The bridge correlates output by Jupyter parent message ID, streams display and error messages, and waits for idle and the shell reply. Each cell has a five-minute execution deadline and an approximate 2 MB output budget. Reset drops live variables and keeps results labeled as previous runs.
6. Save downloads [nbformat 4.5](https://nbformat.readthedocs.io/en/latest/format_description.html). Open reconstructs only editable Python and Markdown sources, assigning new IDs. Ask sends a cell's source and the last 4,000 characters of plain output through the attached session on confirmation.

## Trust boundaries

The random URL is a bearer capability. Keep preview URLs private. Requests require the loopback host, matching origin when present and a custom JSON header for writes. Do not add permissive CORS, arbitrary file routes or an agent execution endpoint. The canvas sends no telemetry. It renders only plain text, a small Markdown subset and PNG/JPEG data. Jupyter HTML, JavaScript, widgets and saved notebook output are ignored.

**The Python kernel is not a sandbox.** It runs as the current OS user. Even with a reduced environment, Python can read accessible files, make network calls, start processes and alter the computer. A confirmation is a review aid. Code from the agent, a file or another user deserves the same scrutiny. The plugin does not intercept other Copilot tools or terminal activity.

The SDK is a development dependency for testing and supplied by Desktop at runtime. User-scope installation copies only the runtime files and skill. CI runs the test suite on Windows, Linux and macOS. Actual rendering and downloads inside the Desktop host require a manual check.
