# Jupyter Notebook for Copilot Desktop

<img src="assets/notebook.svg" width="56" height="56" alt="Orange notebook with a play button">

Use the official [Jupyter Notebook 7](https://jupyter-notebook.readthedocs.io/en/stable/notebook.html) editor beside your Copilot chat. Ask Copilot for small, editable cells, then decide which ones to run. Jupyter handles editing, completion, rich output, keyboard shortcuts, autosave and checkpoints.

**Upgrading from 0.1.x?** Download any in-memory notebooks before closing the old canvas. Update the marketplace plugin, start a new session and use **Import a copy** for those files.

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

Starting Notebook 7 requires [uv](https://docs.astral.sh/uv/getting-started/installation/). Check with `uv --version` in a terminal. If it's missing on Windows, run the following in PowerShell, then fully quit and reopen Copilot Desktop.

```powershell
winget install --id astral-sh.uv -e
```

1. Enter `/notebook` in chat. In **Files** on the left, browse your project and select a file. You can also name a blank notebook or choose **Import a copy**.
2. Select **Start Jupyter**. The first launch may take a few minutes while uv downloads Python and locked packages. Jupyter opens the notebook and can start its kernel. No draft cells run automatically.
3. In a blank code cell, type `sum([4, 9, 8])` and press **Shift+Enter**. You should see **21** and move to the next cell.
4. Save with **Ctrl+S** or **Cmd+S**. Reopen the same file from the launcher's working folder in a new canvas.

If the canvas is missing, check **Customize → Installed** and start a fresh session. If the canvas opens but Python won't start, verify that `uv --version` works in a new terminal and restart the app.

## Ask Copilot to write a notebook

```text
/notebook Use sample sales data to show how monthly revenue changed.
Put the data, totals and chart in separate cells. Leave them for me to run.
```

The plugin adds a **Jupyter Notebook** canvas and a **/notebook** skill. Copilot can append cells to that canvas. It does not capture arbitrary terminal commands, file edits or other chat responses.

## Choose a project file

**Files** lists the current folder, including hidden items. Open a folder to browse it. Use the path above the filter or the up arrow to go back. The filter matches names in the current folder. **Refresh** picks up changes on disk. In a narrow canvas the list moves above the launch controls.

Choose a file, check the **Working folder**, then select **Start Jupyter**. Browsing and selecting files leaves Python stopped. Jupyter uses the displayed folder for relative paths.

| Selection | What opens in Notebook 7 |
| --- | --- |
| Existing `.ipynb` | The original notebook. Saving updates it in place. |
| Python `.py` | A new notebook containing editable code cells split at `# %%` lines. Use a UTF-8 script up to 2 MB. |
| CSV or TSV | A new notebook with a pandas cell that reads up to 100 rows and displays the first five when run. |
| Text, Markdown, JSON, JSONL, XML, YAML or logs | A new notebook with a cell to preview the first 2,000 characters. |
| Other files | A new notebook with a Python `Path` and a cell to show the file name and size. |

New notebooks are saved beside the selected file. You can change the suggested name. If it already exists, the plugin adds a number. Your original script or data file stays unchanged. Choose **New notebook** to clear the selection. Links and special files are listed but disabled. Use **Import a copy** for a hidden notebook or a notebook outside your project (up to 50 MB).

## Working in a notebook

| Action | What happens |
| --- | --- |
| **Shift+Enter** / **Ctrl+Enter** | Run the selection and advance / run it in place. Use the **Run** menu for more options. |
| **Esc**, then **A** or **B** | Enter command mode and insert a cell above or below. Press **Enter** to edit. |
| **Tab** in the editor | Request completions with a connected kernel. |
| **Ask Copilot** | Preview the active cell and up to 4,000 characters of plain output. Choose **Send to chat** to share. Images stay local. |
| **Kernel** menu | Interrupt a calculation, restart the kernel or shut it down. |
| **File** menu | Save, download or restore a checkpoint. Save before closing the canvas to keep recent changes. |
| **Import a copy** | Copy a local nbformat 4 notebook into the working folder, retaining outputs, attachments and metadata. Name collisions get a numeric suffix. |

Copilot drafts queue until you start Jupyter. Later drafts appear at the end of the active notebook without replacing unsaved edits. To work in another file, open another canvas instance. An imported copy uses the new working folder for relative paths.

### Footer controls

The launcher and notebook share a footer. **Copilot Jupyter** opens the repository. Select the version to read release notes.

- **Refresh** updates the launcher file list or reloads the active notebook. If you have unsaved edits, choose **Save and refresh** or **Cancel**. Wait for running cells to finish first.
- **Settings** changes notebook code size, the visibility of **Ask Copilot**, and whether the sharing preview includes text output. Preferences persist locally for future canvases.
- **Show logs** displays the last 150 plugin events for this canvas. Reproduce the problem, refresh the logs and choose **Copy logs**. If clipboard access is blocked, use Ctrl+C or Cmd+C on the selected text. **Clear** removes previous entries. Closing the canvas discards them.
- **Feedback** opens a blank [GitHub issue](https://github.com/AndrewGodlewsky/GitHub-Jupyter-plugin/issues/new). Describe what happened and paste any logs you want to include. You decide what to submit.

### Execution and privacy

**Only open trusted files and review code before running it.** Python runs with your OS permissions, including file and network access. Jupyter serves the working folder shown before launch. For a local project, Copilot supplies that folder when available. Otherwise the plugin uses `~/.copilot/plugin-data/copilot-jupyter/scratch` or the equivalent under `COPILOT_HOME`. Notebooks can contain sensitive output. Check them before sharing or committing.

The locked Python environment includes IPython, NumPy, pandas, Matplotlib and ipywidgets. It is separate from the project's Python environment. Notebook 7 controls rendering and trust. Some rich outputs may require a trusted notebook or rerunning reviewed code. Closing the canvas stops its server and kernels. Saved files and checkpoints remain, while Python variables and temporary server settings do not.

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

Tests use a simulated Copilot session, a simulated DOM, Jupyter's shared document model and a live Notebook 7 server with a Python kernel. See [AGENTS.md](AGENTS.md), [architecture](docs/architecture.md) and [release notes](CHANGELOG.md).

### Desktop smoke test

1. Use the sales prompt above. Start Jupyter and confirm the native menus, toolbar and unexecuted cells appear. Edit a cell while asking Copilot to append another step.
2. Check completion and Shift+Enter. Display a DataFrame, chart and `ipywidgets.IntSlider()`. Confirm skipped cells stay unexecuted.
3. Choose **Ask Copilot** on non-sensitive sample code. Test both cancel and send. Confirm the response arrives in the same chat.
4. Save, close and reopen the file. Check that outputs remain, the kernel starts fresh and the toolbar is usable at narrow canvas widths.
5. Check that the footer stays visible on both screens. Open version notes, change code size, cancel a refresh with unsaved edits, copy logs and check that Feedback opens a new issue form. Leave the form unsubmitted.
6. In a new canvas, browse into a subfolder, filter for a sample CSV and refresh. Select it, start Jupyter and run the preview. Confirm the notebook saves beside the CSV and reopens from **Files**.
