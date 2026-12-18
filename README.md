# Jupyter Notebook for Copilot Desktop

<img src="assets/notebook.svg" width="56" height="56" alt="Orange notebook with a play button">

Ask Copilot to write Python in small, editable cells beside your chat. Review the code, skip steps you don't need, and see results directly beneath each cell. A local Jupyter kernel keeps variables alive between runs.

## Install in GitHub Copilot Desktop

Sign in to GitHub Copilot Desktop with [canvas support](https://docs.github.com/en/copilot/how-tos/github-copilot-app/working-with-canvas-extensions). You can install directly from GitHub without cloning the repository or running npm. If you previously used `install:local`, [remove that copy](#local-development-install) first.

1. **[Add the marketplace](https://github.com/copilot/app/launch?open=ghapp%3A%2F%2Fplugins%2Fmarketplace%2Fadd%3Fsource%3DAndrewGodlewsky%252FGitHub-Jupyter-plugin)**. Allow GitHub to open Copilot Desktop and confirm the repository. Choose `main` if asked for a branch.
2. **[Install copilot-jupyter](https://github.com/copilot/app/launch?open=ghapp%3A%2F%2Fplugins%2Finstall%3Fsource%3Dcopilot-jupyter%2540copilot-jupyter)**. Confirm the installation, then check **Customize → Installed** and make sure the plugin is enabled.
3. Start a **new local project session** and type `/notebook`. You can also ask Copilot to **open the Jupyter Notebook canvas**.

### Install manually from Customize

If the links don't open the app, follow [GitHub's marketplace instructions](https://docs.github.com/en/copilot/how-tos/github-copilot-app/customize-github-copilot-app#adding-a-plugin-marketplace).

1. In the app sidebar, open **Customize**. Select the marketplace settings control next to the marketplace dropdown.
2. Add a marketplace and paste this repository URL. Select `main` if prompted, then confirm.

   ```text
   https://github.com/AndrewGodlewsky/GitHub-Jupyter-plugin
   ```

3. In **Customize → Browse**, select the new marketplace, search for **copilot-jupyter**, and choose **Install**. If the app asks for the full plugin identifier, paste this value.

   ```text
   copilot-jupyter@copilot-jupyter
   ```

4. Check that the plugin is enabled under **Installed**, then start a new local project session.

### Run your first cell

Running Python requires [uv](https://docs.astral.sh/uv/getting-started/installation/). Check with `uv --version` in a terminal. If it's missing on Windows, run the following in PowerShell, then fully quit and reopen Copilot Desktop.

```powershell
winget install --id astral-sh.uv -e
```

Open a blank notebook with `/notebook`, choose **Try a plotting example**, and review the code. Check the data and chart cells, leave the average unchecked, and select **Run selected**. Confirm **Run locally**. The first run may download Python and packages. You should see a line chart under the last cell and no output under the average.

If the canvas is missing, check **Customize → Installed** and start a fresh session. If the canvas opens but Python won't start, verify that `uv --version` works in a new terminal and restart the app.

## Ask Copilot to write a notebook

```text
/notebook Use sample sales data to show how monthly revenue changed.
Put the data, totals and chart in separate cells. Leave them for me to run.
```

The plugin adds a **Jupyter Notebook** canvas and a **/notebook** skill. Copilot can append cells to that canvas. It does not capture arbitrary terminal commands, file edits or other chat responses.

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

### Local development install

To test a checkout instead of the marketplace version, use Node.js 24+ and uv. Run `npm run install:local` from the repository root and start a new Copilot Desktop session.

The installer copies the extension to `~/.copilot/extensions/copilot-jupyter` and the [personal skill](https://docs.github.com/en/copilot/concepts/agents/about-agent-skills) to `~/.copilot/skills/notebook`. It honors `COPILOT_HOME` and refuses to overwrite either directory. To remove or replace a local copy, close the session and move those two installed folders aside.

For a standalone preview, run `npm run preview` and open the private local URL printed in the terminal. Ctrl+C shuts it down. Preview uses the current directory and the same kernel and panel. Chat features are available in Desktop.

### Automated checks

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
