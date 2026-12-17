# Jupyter Notebook for Copilot Desktop

<img src="assets/notebook.svg" width="56" height="56" alt="Orange notebook with a play button">

Ask Copilot to write Python in small, editable cells beside your chat. Review the code, skip steps you don't need, and see results directly beneath each cell. A local Jupyter kernel keeps variables alive between runs.

```text
/notebook Use sample sales data to show how monthly revenue changed.
Put the data, totals and chart in separate cells. Leave them for me to run.
```

The plugin adds a **Jupyter Notebook** canvas and a **/notebook** skill. Copilot can append cells to that canvas. It does not capture arbitrary terminal commands, file edits or other chat responses.

## Try this checkout

Use **Node.js 24+**, [uv](https://docs.astral.sh/uv/getting-started/installation/) and a version of GitHub Copilot Desktop with [canvas extensions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions). Run this in the repository root:

```sh
npm run install:local
```

Start a **new Copilot Desktop session**, enable the extension if prompted and enter the example above. You can also ask “Open the Jupyter Notebook canvas” and choose **Try a plotting example**.

The installer copies the extension to `~/.copilot/extensions/copilot-jupyter` and the [personal skill](https://docs.github.com/en/copilot/concepts/agents/about-agent-skills) to `~/.copilot/skills/notebook`. It honors `COPILOT_HOME` and refuses to overwrite either directory. For removal or replacement, close the session and move those two installed folders aside. No npm dependency installation or build is required for use.

For a standalone preview, run `npm run preview` and open the private local URL printed in the terminal. Ctrl+C shuts it down. Preview uses the current directory and the same kernel and panel. Chat features are available in Desktop.

## Marketplace installation

In **Customize**, add `AndrewGodlewsky/GitHub-Jupyter-plugin` as a marketplace using the `main` branch. Install and enable `copilot-jupyter@copilot-jupyter`, then start a new session. Remove a local copy first to avoid duplicate registrations.

## Working in a notebook

| Action | What happens |
| --- | --- |
| Press play or Shift + Enter in a Python cell | Run only that cell. The number in brackets shows execution order. |
| Check several cells and select **Run selected** | Run them from top to bottom, skipping unchecked cells and stopping on the first error. |
| Choose **Code** or **Text** | Add Python or a note. Markdown supports headings, bullets, bold and inline code. Use the pencil or Shift + Enter to preview a note. |
| Edit a cell | Clear its previous output. Already executed Python state stays in memory. Rerun dependent steps yourself. |
| Select **Ask** | Confirm sharing that cell's source and up to 4,000 characters of text output with Copilot for help. Images stay local. |
| Interrupt or reset | Interrupt the active cell and skip the rest of the batch. Reset stops the kernel and clears variables. The next run starts a new kernel. |
| **Save .ipynb** | Download a standard Python notebook with source, execution counts and current outputs. **Save before closing.** The canvas holds work in memory. |
| **Open** | Replace the notebook with code and Markdown from a Python nbformat 4 file. Saved outputs, metadata and attachments are discarded. Keep the original file. |

### Execution and privacy

**Review code before running it.** Python runs with your OS permissions and can access files and the network. This is not a sandbox. Opening a canvas or receiving cells never starts Python. The first run asks for confirmation and shows the working folder. For a local project this comes from Copilot session metadata when available. Otherwise the plugin uses a scratch folder under `~/.copilot/plugin-data/copilot-jupyter`.

The first run may download Python and locked packages through uv. The environment includes IPython, NumPy, pandas and Matplotlib. It is separate from the project's Python environment. Use a static Matplotlib plot or a final expression for an inline result. The panel displays plain text, tracebacks, PNG and JPEG. Interactive input, widgets and HTML displays are unsupported.

A notebook accepts up to 200 cells with 50,000 characters each. Imports are limited to 12 MB. A cell has a five-minute execution deadline and approximately 2 MB of captured output. On timeout the kernel resets. If an interrupt is delayed by a native operation, use **Reset kernel**.

## Development

```sh
npm ci --ignore-scripts
npm run check
npm test
npm run test:kernel
```

The checks cover manifest and release consistency, the Python lock, syntax, canvas registration with a simulated session, panel behavior in a simulated DOM, loopback access, installer safety and real Jupyter execution. See [AGENTS.md](AGENTS.md), [architecture](docs/architecture.md) and [release notes](CHANGELOG.md).

### Desktop smoke test

1. Install one copy, start a local project session and ask for the sample notebook. Confirm cells appear unexecuted. Edit one while asking Copilot to append a follow-up.
2. In a blank canvas load the plotting example. Check the data and chart cells. Run them and confirm the average stays unexecuted and the chart appears inline.
3. Reset and run the chart alone. Expect a missing-variable error. Use **Ask** with non-sensitive sample code and confirm the response appears in the same chat.
4. Save the notebook, reopen it, verify that only sources return, then close the canvas. Check light and dark appearance and a narrow panel.
