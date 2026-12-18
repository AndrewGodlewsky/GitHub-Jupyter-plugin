# Jupyter Notebook for Copilot Desktop

<img src="assets/notebook.svg" width="56" height="56" alt="Orange notebook with a play button">

Run one idea at a time beside your Copilot chat. Choose **Run** on a card to run just that cell. To run several, check their boxes and use the button above the notebook, such as **Run 2 code cells**. The cards use [Jupyter Notebook 7](https://jupyter-notebook.readthedocs.io/en/stable/notebook.html) for editing, completion, widgets, output and autosave. **Classic Jupyter** shows the full native menus and toolbar for the same live notebook.

**Upgrading from 0.1.x?** Download any in-memory notebooks before closing the old canvas. Update the marketplace plugin, start a new session and use **Import .ipynb copy…** for those files.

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

1. Enter `/notebook` in chat. In **Files** on the left, browse your project and select a file. You can also name a blank notebook or choose **Import .ipynb copy…**.
2. Check the destination, then choose **Create notebook**, **Create imported copy** or **Open notebook**. The first launch may take a few minutes while uv downloads Python and locked packages. Jupyter opens the notebook and can start its kernel. No draft cells run automatically.
3. In a blank code cell, type `sum([4, 9, 8])` and press **Shift+Enter**. You should see **21** and move to the next cell.
4. Choose **Save notebook** or press **Ctrl+S** or **Cmd+S**. Check for **Saved** beside the notebook path. [See where changes go](#where-changes-go).

If the canvas is missing, check **Customize → Installed** and start a fresh session. If the canvas opens but Python won't start, verify that `uv --version` works in a new terminal and restart the app.

## Ask Copilot to write a notebook

```text
/notebook Use sample sales data to show how monthly revenue changed.
Put the data, totals and chart in separate cells. Leave them for me to run.
```

The plugin adds a **Jupyter Notebook** canvas and a **/notebook** skill. Copilot can append cells to that canvas. It does not capture arbitrary terminal commands, file edits or other chat responses.

### Break a file into runnable steps

**Already looking at an empty notebook?** Choose **Split a file with AI…** above the first cell and pick a local script. This uses the current notebook. No second notebook or link to the original file is created. You can also paste code into the empty cell and choose **Split this cell with AI…**.

1. Review the source for secrets. Choose **Logical steps**, **By function**, **Explain**, **Debug** or **Deep dive**. Optionally describe the result you want to inspect.
2. Choose **Send to Copilot for splitting**. Wait for the number of proposed code cells to appear in the notebook. If Copilot only replies in chat, ask it to submit the steps to the canvas. **Stop waiting** expires that request.
3. Choose **Review steps**. Inspect the code, then choose **Insert steps** for a picked file or **Replace with steps** for existing source. **Review later** keeps the suggestion available. **Dismiss** discards it.
4. Press **Run** on the first code cell. Check its output, then run the next step when ready. Applying the split never runs code.

**Starting from Files?** Select the script, choose **Split with AI → Create & preview for AI** and follow the same review steps. This route saves a separate notebook beside the file with a non-executable source cell. Canceling the preview keeps that local copy. Choose **Split this cell with AI…** to resume. For a supported script, this route can also [link edits back to the original](#apply-notebook-changes-to-a-script).

AI splitting accepts nonempty UTF-8 text up to 50,000 characters. For a larger Python file use **Use original code** where possible, then split individual cells. Use the regular data preview for binary or large data files. AI features require a connected Copilot session.

### Work on one cell in main chat

Choose **Talk to AI** on a cell. Add a question or leave the message blank to focus the conversation. The preview includes the source and optionally up to 4,000 characters of plain output. Uncheck **Include text output with this message** to omit results for just this request. Images stay local. Only **Send to chat** shares the preview.

Ask for an edit in the main conversation, such as “Handle missing dates in this step.” Select **Review** when the suggestion arrives. Applying an edit clears stale results on that cell and leaves the other cells alone. If you edited or deleted the cell in the meantime, the plugin blocks replacement. Dismiss the suggestion and share the updated cell.

Continue with follow-up edits to the same cell or choose **End chat focus**. Each canvas has one focus. Sending another cell changes the target. Check **Split into small runnable Python steps** to break down an existing cell. Applying a split ends that focus.

## Choose a project file

**Files** lists the current folder, including hidden items. Open a folder to browse it. Use the path above the filter or the up arrow to go back. The filter matches names in the current folder. **Refresh files** picks up changes on disk. In a narrow canvas the list moves above the launch controls.

Select a file to preview what will open. Check the suggested path before confirming. The path is relative to your project. Browsing and selecting files leaves Python stopped. Jupyter uses the displayed working folder for relative paths.

### Where changes go

- **Open notebook** edits the selected `.ipynb` in place. Jupyter can autosave edits, including new Copilot drafts. To protect the original, check **Work on a copy**, name it and choose **Create and open copy**. Copies include saved outputs and metadata and support notebooks up to 50 MB.
- **Create notebook** saves a new `.ipynb` beside a script or data file. If `plot.ipynb` already exists when you select `plot.py`, choose **Select existing plot.ipynb instead** to resume your notebook. Confirm **Open notebook**. Opening an existing notebook does not restore the link to a script.
- **Save notebook** saves the path in the header. Check for **Saved** before closing. If saving fails, keep the page open, check the folder permissions and choose **Retry save**.
- **Review script…** opens a separate [review of a linked script](#apply-notebook-changes-to-a-script). Only **Apply to source file** writes the reviewed changes to that script.

### What opens for each file type

| Selection | What opens in Notebook 7 |
| --- | --- |
| Existing `.ipynb` | The original notebook. Saving updates it in place. |
| Python `.py` | A new notebook containing editable code cells split at `# %%` lines. Use a UTF-8 script up to 2 MB. |
| `.js`, `.ts`, `.ps1`, `.sql` | A new notebook with one editable cell and a visible language marker. Use a UTF-8 script up to 2 MB. |
| CSV or TSV | A new notebook with a pandas cell that reads up to 100 rows and displays the first five when run. |
| Text, Markdown, JSON, JSONL, XML, YAML or logs | A new notebook with a cell to preview the first 2,000 characters. |
| Other files | A new notebook with a Python `Path` and a cell to show the file name and size. |

New notebooks are saved beside the selected file. You can change the suggested name. If it already exists, the plugin adds a number. Your original script or data file stays unchanged. Choose **Start blank** to clear the selection. Links and special files are listed but disabled. Use **Import .ipynb copy…** for a hidden notebook or a notebook outside your project (up to 50 MB).

## Developer tools

Choose **Use plotting example → Create example notebook** in the launcher. Open **Inspect**, run the first code cell and pin `len(hours)`. Add a value to the list and run the first cell again. The inspector shows the previous value. Run the chart twice, then open **More → Compare outputs** on the chart.

| Control | How to use it |
| --- | --- |
| **Inspect → Variables** | Expand a value for a bounded preview. Pin up to 20 names, built-in container lookups like `items[0]` or `row['total']`, or `len(items)`. Arbitrary expressions and method calls are disabled. **Ask about value** opens a sharing preview. |
| **Inspect → Timeline** | See run order, duration, errors and skipped steps. **Saved output** means the output came from disk. **May be outdated** means you edited or reran an earlier step, edited this step or reset the kernel. This conservative warning can include unrelated later cells. |
| **More → Run with dependencies** | Review likely prerequisites in notebook order before running. The Python analyzer looks at earlier definitions, references, imports and common mutations. Dynamic code, magics, side effects and external state can confound it. Rerunning setup can repeat writes. |
| **More → Copy standalone code** | Preview and copy the step and estimated prerequisites. External packages and data files are still required. |
| **More → Cell history** | Preview an earlier source and restore it without running it. The current output is cleared. |
| **More → Compare outputs** | Compare the last two available text or PNG snapshots for this cell. Large images and interactive widgets are excluded. |
| **Error help…** | Preview an error before asking Copilot to explain, fix or suggest alternatives. Check **Include text output with this message** to include the traceback. |
| **More → Generate tests** | Review a test proposal and insert it below the original cell. Run it yourself when ready. |
| **Talk about selection** | Check 2–30 code or text cells, up to 100,000 source characters total. Discuss, combine or reorganize them. Review exactly what will be shared. Approved replacements go at the first selected position. Unchecked cells stay in the notebook. |

History, snapshots, watches and the timeline are local to the open page. Refreshing clears them. The notebook itself still saves through Jupyter.

### Apply notebook changes to a script

Open a supported script from **Files** and create a notebook. Edit its code, choose **Review script…** beside **Save notebook** and select a section if prompted. You can also use **More → Review source changes…** on the linked cell. Check the removed and added lines, then choose **Apply to source file**. For a split Python step, the preview covers its linked code cells together. The plugin preserves surrounding code and refuses an update if the file changed on disk. Use version control for permanent history.

Only a script selected in the current canvas gets a link. Reopening an existing notebook, importing it, mixing line endings or combining separate source regions can leave cells unlinked. A Python translation cannot be written over a script in another language.

### Choose a runtime

Use **More → Change language → Set language**. Review the new first line before running. These markers require the plugin's kernel when reopening a notebook elsewhere.

| Language | Runtime and state |
| --- | --- |
| Python | The locked environment by default. To use the project root's `.venv`, install a compatible ipykernel 7.4+ and dependencies there, then explicitly select **Use trusted project .venv** before starting. Only select an environment you trust. |
| JavaScript / TypeScript | `%%jsnode` / `%%typescript` use Node 24+ on PATH. TypeScript uses Node's built-in type stripping. |
| PowerShell | `%%powershell` uses `pwsh` or `powershell` on PATH without loading a profile. |
| SQL | `%%sql` uses an in-memory SQLite database shared until kernel restart. Each query displays up to 100 rows. |

Node and PowerShell cells launch a fresh local process per run with a 60-second timeout. Use explicit output such as `console.log`. They do not share variables across cells. All runtimes have your local permissions.

## Working in a notebook

| Action | What happens |
| --- | --- |
| **▶ Run** | Run only that code cell, even when other cells are checked. |
| **Run 2 code cells** (count varies) | Run checked code in notebook order. Text cells are skipped. A failure or an edit to a pending step stops the batch. **Uncheck all** resets the group. |
| **More → Clear output** / **Delete cell…** | Clear results while keeping code and variables, or review a cell before removing it. |
| **+ Code** / **+ Text** | Add a code or Markdown cell below the active one. |
| **Classic Jupyter** / **Cell view** | Switch between Jupyter’s native toolbar and the card controls without restarting the kernel. |
| **Shift+Enter** / **Ctrl+Enter** | Run Jupyter’s active selection and advance / run it in place. These shortcuts ignore card checkboxes. Use the **Run** menu for more options. |
| **Esc**, then **A** or **B** | Enter command mode and insert a cell above or below. Press **Enter** to edit. |
| **Tab** in the editor | Request completions with a connected kernel. |
| **Talk to AI** | Focus main chat on one cell. Review a proposed revision or ask Copilot to split it into steps. |
| **Kernel** menu | Interrupt a calculation, restart the kernel or shut it down. |
| **File** menu | Save, download or restore a checkpoint. Save before closing the canvas to keep recent changes. |
| **Import .ipynb copy…** | Copy a local nbformat 4 notebook into the working folder, retaining outputs, attachments and metadata. Name collisions get a numeric suffix. |

Copilot drafts queue until you start Jupyter. Ordinary drafts appear at the end of the active notebook. **Files** toggles the project sidebar, which opens by default on wide canvases. Choose **Back to notebook** on the open file to keep the session. When changing files, check both paths and confirm **Switch notebooks** or **Save and switch** to stop the current kernel. Switching clears variables and ends cell chat. Open a separate canvas to keep two kernels running.

### Footer controls

The launcher and notebook share a footer. **Copilot Jupyter** opens the repository. Select the version to read release notes.

- **Refresh files** updates the current folder. **Reload notebook…** asks before clearing the page’s history, watches and checked cells. If you have unsaved edits, choose **Save and reload** or **Cancel**. Wait for running cells to finish first.
- **Settings → Theme** follows the device by default. Choose **Dark** or **Light** to override it for the launcher, notebook and Files panel. Settings also control code size, **Talk to AI** visibility and the output sharing default. Preferences persist locally.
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

See the [usability review](docs/usability.md) for the interaction risks and a short first-use walkthrough.

1. Use the sales prompt above. Choose **Create notebook** and confirm the card controls and unexecuted cells appear. Switch to **Classic Jupyter** and back. Edit a cell while asking Copilot to append another step.
2. Check completion and Shift+Enter. Display a DataFrame, chart and `ipywidgets.IntSlider()`. Confirm skipped cells stay unexecuted.
3. Choose **Talk to AI** on non-sensitive sample code. Test cancel, send, apply and a follow-up edit. Check that editing a cell while waiting blocks a stale suggestion.
4. Save, close and reopen the file. Check that outputs remain, the kernel starts fresh and the toolbar is usable at narrow canvas widths.
5. Check that the footer stays visible on both screens. Open version notes, change code size, cancel a refresh with unsaved edits, copy logs and check that Feedback opens a new issue form. Leave the form unsubmitted.
6. In a new canvas, browse into a subfolder, filter for a sample CSV and refresh. Select it, start Jupyter and run the preview. Confirm the notebook saves beside the CSV and reopens from **Files**.
7. In a blank notebook, choose **Split a file with AI…** and use a synthetic script. Check cancel, send, review and insertion. Repeat via **Files → Split with AI → Create & preview for AI**. Confirm the original file is unchanged. Check both workflows in **Settings → Theme → Dark**.
8. Open **Inspect**, pin a watch and check the timeline. Try the dependency preview, compare two chart runs, review test generation and restore an edit. Test source sync only on a disposable script. Modify it externally and confirm the write is blocked.
