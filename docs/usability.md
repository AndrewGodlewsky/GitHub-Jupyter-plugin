# Usability review · 0.7.1

The most important question for each control is “What will this affect?” A developer trying one expression should be able to predict which code runs, which file changes and what leaves the computer.

This review traced the launcher, notebook controls, Copilot bridge, inspector, file writes and recovery paths in the code. It uses [usability heuristics](https://www.nngroup.com/articles/ten-usability-heuristics/) for visibility, error prevention and user control, plus W3C guidance on [button states](https://www.w3.org/WAI/ARIA/apg/patterns/button/) and [modal dialogs](https://www.w3.org/WAI/ARIA/apg/patterns/dialog-modal/). The risks below are judgments about the interactions. They still need observation in Copilot Desktop.

## Highest risks

| Task | What made it hard to predict | What changed |
| --- | --- | --- |
| Open a project file | “Start Jupyter” could edit an existing file or create a new one. | The primary button names the action. The launcher identifies in-place edits, copies, destinations and name conflicts. **Work on a copy** leaves the original alone. Selecting an import method is reversible. |
| Run just the steps I want | The active editor, checked cards and Jupyter’s native selection can differ. | Each card has **Run**. Checking cards reveals their numbers, a code-cell count and **Uncheck all**. Run progress names the current cell. A failed batch reports how many steps were skipped. |
| Ask about one section | An unrelated card could open a pending edit. Sharing output required understanding a global setting. | The preview names its target and offers a per-message output choice. Only the targeted cards offer review. **Review later** keeps the suggestion, **Dismiss** drops it and the approval button describes the edit. |
| Protect code and results | Clearing output and deleting code were neighboring actions. Saving a notebook and updating the original script were easy to confuse. | **More** separates output cleanup, confirmed deletion and source review. A delete preview shows the cell and checks it again at confirmation. Writing to a linked file requires a reviewed diff. |
| Recover without losing work | Refresh could rescan a folder or discard page history. | **Refresh files** rescans. **Reload notebook** explains what will reset. **Save and switch** explains that the old kernel ends. Cancel keeps the page open. |

## Everyday friction

- **Finding tools.** Frequent actions stay on the card. **More** groups advanced actions by purpose and changes to **Error help** after a failed run. Changing language explains its effect before editing code.
- **Understanding results.** Saved output can appear before any variables exist. The card distinguishes saved output, a current run, failure and potentially outdated results. This warning is conservative because the plugin cannot infer every dependency.
- **Navigating narrow panels.** Files and Inspect have visible close controls and report their expanded state. Opening one at narrow widths closes the other. Watches show input examples and expanded variable details survive a refresh.

## First-use walkthrough for Desktop

Use disposable, non-sensitive examples. Before each action, ask the tester to predict the outcome. Record any hesitation or mismatch, especially where the control appears safe but the consequences are persistent.

1. Choose **Use plotting example**. Check that no file appears until **Create example notebook**. Confirm that the code cells start idle.
2. Check the first and last code cells. Run only the first card. The chart should stay idle. Use **Run 2 code cells** and confirm the average stays skipped. Clear the checks.
3. Open **Talk to AI** on the first result. Exclude output, verify the preview and cancel. Send a separate request for a small edit. Defer review, reopen it from that same card and dismiss it.
4. Preview deletion and cancel. Pin `len(hours)` in **Inspect**. Cancel a notebook reload and check that the watch and cell remain.
5. Reopen the example with **Work on a copy**. Edit and save. Check that the original still has its previous contents. Switch to a disposable script. Confirm the destination and check that saving edits only changes the notebook. Review the original-file diff and close it without writing.
6. Repeat at a narrow width and with keyboard navigation. Check visible focus, Escape, focus return, scrolling, and the footer in both themes. Toggle **Classic Jupyter** and return to **Cell view** without losing edits.

The simulated DOM tests cover state and commands. They cannot establish real host layout, keyboard routing, screen reader behavior or whether these labels are clear to a first-time user.
