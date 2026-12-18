import { createTracker, inspector } from './inspect.mjs';
import { cellTools, languageOf } from './tools.mjs';

// Keep Jupyter's live editors and output widgets. Controls refer to stable cell
// IDs because cell indices change when users insert, move or delete a step.
export function applyProposal(model, focus) {
  const index = model.cells.findIndex(c => c.id === focus.cellId);
  const cell = model.cells[index];
  const targets = focus.selection ?? [focus];
  const indices = targets.map(t => model.cells.findIndex(c => c.id === t.cellId));
  if (!cell || targets.some((t, i) => indices[i] < 0 || (i && indices[i] <= indices[i - 1]) ||
      model.cells[indices[i]].cell_type !== t.kind || model.cells[indices[i]].getSource() !== t.source)) {
    throw new Error('This cell changed or was removed. Dismiss the proposal and share the current version.');
  }
  const changes = focus.proposal.cells;
  model.transact(() => {
    if (focus.purpose === 'tests') {
      model.insertCells(index + 1, changes);
    } else if (focus.selection) {
      for (const position of indices.reverse()) model.deleteCell(position);
      model.insertCells(index, changes);
    } else if (!focus.split && cell.cell_type === changes[0].cell_type) {
      cell.setSource(changes[0].source);
      if (cell.cell_type === 'code') {
        cell.setOutputs([]);
        cell.execution_count = null;
      }
    } else {
      model.insertCells(index + 1, changes);
      model.deleteCell(index);
    }
  });
}

export async function runSteps(book, commands, ids, cancelled = () => false, tracker, onStep) {
  const steps = book.model.sharedModel.cells.filter(c => ids.has(c.id) && c.cell_type === 'code')
    .map(cell => ({ cell, source: cell.getSource() }));
  const order = book.model.sharedModel.cells.filter(c => c.cell_type === 'code');
  let completed = 0, failed;
  try {
    for (const { cell, source } of steps) {
      if (cancelled()) break;
      if (tracker && completed) {
        for (const skipped of order.slice(order.indexOf(steps[completed - 1].cell) + 1, order.indexOf(cell))) {
          tracker.skipped(skipped);
        }
      }
      const index = book.model.sharedModel.cells.indexOf(cell);
      if (index < 0 || cell.getSource() !== source) throw new Error('A selected step changed. Review it before running again.');
      book.deselectAll();
      book.activeCellIndex = index;
      if (book.activeCell?.model.sharedModel !== cell) throw new Error('Could not select this step.');
      completed++;
      onStep?.(index + 1, completed, steps.length);
      tracker?.begin(cell);
      let ok = false;
      try { ok = await commands.execute('notebook:run-cell') === true; }
      finally { tracker?.finish(cell, ok); }
      if (!ok) { failed = index + 1; break; }
    }
  } finally {
    for (const { cell } of steps.slice(completed)) tracker?.skipped(cell);
  }
  return { completed, failed, skipped: steps.length - completed };
}

const el = (tag, text, cls) => {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (cls) node.className = cls;
  return node;
};
function button(label, click, cls, title) {
  const node = el('button', label, cls);
  node.type = 'button';
  node.onclick = click;
  if (title) {
    node.title = title;
    node.setAttribute('aria-label', title);
  }
  return node;
}
function dialog(title) {
  const box = el('dialog', '', 'cj-modal');
  box.setAttribute('aria-label', title);
  box.append(el('h2', title));
  box.onclose = () => box.remove();
  document.body.append(box);
  return box;
}

const projectPath = (folder, file) => [folder, file].filter(Boolean).join('/');

function confirmSwitch(action, current, dirty) {
  const box = dialog(dirty ? 'Save and switch files?' : 'Switch notebooks?');
  const destination = projectPath(action.folder, /\.ipynb$/i.test(action.name) ? action.name : action.name + '.ipynb');
  box.append(el('h3', dirty ? 'Save changes and close' : 'Close saved notebook'), el('pre', current),
    el('h3', action.mode === 'open' ? 'Open' : 'Create and open'), el('pre', destination),
    el('p', 'Switching ends cell chat and clears variables, watches, history and the timeline. Saved results stay in the notebook.'));
  const actions = el('div', '', 'cj-actions');
  actions.append(button('Cancel', () => box.close()), button(dirty ? 'Save and switch' : 'Switch notebooks', () => box.close('switch'), 'cj-primary'));
  box.append(actions);
  box.showModal();
  return new Promise(resolve => box.addEventListener('close', () => resolve(box.returnValue === 'switch'), { once: true }));
}

export function mountWorkspace(panel, app, api, share) {
  const book = panel.content;
  const model = book.model.sharedModel;
  const selected = new Set();
  const rows = new Map();
  const commands = app.commands;
  const header = el('header');
  header.id = 'cj-workspace';
  const identity = el('div', '', 'cj-identity');
  const title = el('div', '', 'cj-title');
  const name = el('strong');
  const status = el('span');
  title.append(name, status);
  const logo = el('img');
  logo.src = new URL('notebook.svg', import.meta.url);
  logo.alt = '';
  const project = el('iframe');
  project.id = 'cj-project';
  project.title = 'Project files';
  project.hidden = true;
  const bar = el('div', '', 'cj-tools');
  const selection = el('div', '', 'cj-batch');
  const summary = el('span', '', 'cj-summary');
  summary.setAttribute('role', 'status');
  const hint = el('span', 'Check cells to run several together.', 'cj-guide');
  const note = el('div', '', 'cj-note');
  note.setAttribute('role', 'status');
  const message = el('span');
  const focusBar = el('div', '', 'cj-focus');
  let focus, canAsk = false, running = false, cancelled = false, leaving = false, classic = false;
  let timeout, inspect, projectPython = false, progress = '';
  let workingFolder = '', linkedScript, saveState;
  const notebookPath = () => projectPath(workingFolder, panel.context.path);
  const kernel = () => panel.sessionContext.session?.kernel;
  const busy = () => running || ['busy', 'starting', 'restarting'].includes(kernel()?.status);
  const tell = text => {
    clearTimeout(timeout);
    message.textContent = text;
    timeout = setTimeout(() => { message.textContent = ''; }, 5500);
  };
  const guard = fn => async () => {
    try { await fn(); } catch (error) { tell(error.message); }
  };
  const command = id => commands.execute('notebook:' + id);
  const add = kind => guard(async () => {
    book.deselectAll();
    await command('insert-cell-below');
    if (kind === 'markdown') await command('change-cell-to-markdown');
    book.mode = 'edit';
    book.activeCell?.editor?.focus();
  });
  function saving(_, value) {
    saveState = value;
    save.disabled = value === 'started';
    save.textContent = save.disabled ? 'Saving…' : value === 'failed' ? 'Retry save' : 'Save notebook';
    update();
  }
  const save = button('Save notebook', async () => {
    saving(null, 'started');
    try {
      await panel.context.save();
      saving(null, 'completed');
      tell(panel.context.model.dirty ? 'Newer edits are still unsaved.' : 'Saved ' + notebookPath() +
        (linkedScript ? '. This save leaves ' + linkedScript + ' unchanged.' : ''));
    } catch {
      saving(null, 'failed');
      tell('Could not save ' + notebookPath() + '. Keep this notebook open. Check folder permissions and retry.');
    }
  }, 'cj-outline');

  function layout() {
    document.documentElement.style.setProperty('--cj-top', header.offsetHeight + 'px');
    document.body.classList.toggle('cj-with-files', !project.hidden);
    app.shell.fit?.();
    app.shell.update?.();
  }
  function files(show) {
    if (show && window.innerWidth < 870) inspect?.close();
    if (show && !project.src) project.src = new URL('files.html', import.meta.url);
    project.hidden = !show;
    filesButton.setAttribute('aria-expanded', String(show));
    layout();
  }
  const filesButton = button('Files', () => files(project.hidden));
  filesButton.setAttribute('aria-controls', project.id);
  const inspectButton = button('Inspect', () => {
    if (window.innerWidth < 870 && !project.hidden) files(false);
    inspect.toggle();
  }, '', 'Inspect variables and run timeline');
  inspectButton.setAttribute('aria-controls', 'cj-inspector');
  inspectButton.setAttribute('aria-expanded', 'false');
  const view = button('Classic Jupyter', () => {
    classic = !classic;
    document.body.classList.toggle('cj-cards', !classic);
    view.textContent = classic ? 'Cell view' : 'Classic Jupyter';
    view.title = classic ? 'Show cell cards and checked actions' : 'Show native Jupyter menus and toolbar';
    panel.toolbar[classic ? 'show' : 'hide']?.();
    layout();
  });
  view.title = 'Show native Jupyter menus and toolbar';
  const run = button('Run checked', () => execute(selected), 'cj-primary');
  const tracker = createTracker(model, () => { update(); inspect?.update(); });
  const canChat = () => canAsk && !document.body.classList.contains('cj-hide-ask');
  function startChat(cell, split, options = {}) {
    if (focus?.proposal) {
      tell('Review or dismiss the pending suggestion before starting another request.');
      return;
    }
    const cells = options.cells ?? [cell];
    const numbers = cells.map(item => model.cells.indexOf(item) + 1);
    share(cell, split, { ...options, numbers,
      isCurrent: () => cells.every((item, i) => item.id === 'value' || model.cells[numbers[i] - 1] === item),
      sent: () => tell('Sent to Copilot. Continue in main chat.'),
      replacing: Boolean(focus && focus.cellId !== cell.id) });
  }
  const shared = { panel, tracker, model, api, share: startChat, kernel, busy, execute, canChat, tell, el, button, dialog, layout,
    inspectButton, deleteCell, hasProposal: () => Boolean(focus?.proposal) };
  const tools = cellTools(shared);
  const reviewScript = button('Review script…', guard(() => tools.reviewScript()), 'cj-outline');
  reviewScript.hidden = true;
  reviewScript.setAttribute('aria-haspopup', 'dialog');
  const discuss = button('Talk about selection', () => tools.selection(model.cells.filter(c => selected.has(c.id))), 'cj-talk');
  const uncheck = button('Uncheck all', () => {
    selected.clear();
    refreshRows();
    hint.tabIndex = -1;
    hint.focus();
  });
  const stop = button('Stop', guard(async () => {
    cancelled = true;
    tell('Stopping execution…');
    await command('interrupt-kernel');
  }), 'cj-stop', 'Stop the current run');
  const reset = button('Restart kernel…', guard(() => command('restart-kernel')), '', 'Restart kernel and clear variables');
  identity.append(logo, title, filesButton, inspectButton, save, reviewScript, view);
  selection.append(summary, run, discuss, uncheck);
  bar.append(button('+ Code', add('code'), '', 'Add a code cell below the active cell'),
    button('+ Text', add('markdown'), '', 'Add a Markdown text cell below the active cell'),
    hint, el('span', '', 'cj-spacer'), stop, reset, selection);
  note.append(message, focusBar);
  header.append(identity, bar, note);
  document.body.append(header, project);
  document.body.classList.add('cj-cards', 'cj-live');
  panel.toolbar.hide?.();
  const resize = new ResizeObserver(layout);
  resize.observe(header);
  inspect = inspector(shared);
  project.closeFiles = () => { files(false); filesButton.focus(); };
  project.activeNotebook = () => panel.context.path;
  files(window.innerWidth >= 870);

  project.switchNotebook = async action => {
    if (action.mode === 'open' && projectPath(action.folder, action.name) === notebookPath()) {
      project.closeFiles();
      return;
    }
    if (busy() || leaving) throw new Error('Wait for the current run to finish.');
    if (focus?.proposal) throw new Error('Review or dismiss the AI proposal first.');
    if (!await confirmSwitch(action, notebookPath(), panel.context.model.dirty)) return;
    leaving = true;
    const lock = dialog('Saving and switching notebooks…');
    lock.oncancel = event => event.preventDefault();
    lock.showModal();
    let stopped = false;
    try {
      if (panel.context.model.dirty) await panel.context.save();
      if (panel.context.model.dirty || busy()) throw new Error('Notebook changed. Save before switching.');
      await api('command', { type: 'leave', path: panel.context.path });
      stopped = true;
      const data = await api('command', action);
      location.replace(data.path);
    } catch (error) {
      if (stopped) {
        lock.replaceChildren(el('h2', 'Could not open that file'), el('p', error.message),
          el('p', 'Your previous notebook is saved.'), button('Choose another file', () => location.replace(new URL('.', import.meta.url)), 'cj-primary'));
      } else {
        leaving = false;
        lock.close();
        throw error;
      }
    }
  };

  async function deleteCell(cell) {
    const index = model.cells.indexOf(cell);
    if (index < 0 || busy()) throw new Error('Wait for the run to finish and check the cell again.');
    book.deselectAll();
    book.activeCellIndex = index;
    if (book.activeCell?.model.sharedModel !== cell) throw new Error('Cell moved. Open its menu again.');
    await command('delete-cell');
    tell('Cell deleted. Use Jupyter’s Undo cell operation to restore it.');
  }

  function update() {
    name.textContent = name.title = notebookPath();
    save.title = 'Save changes to ' + notebookPath() + (linkedScript ? ' only. Review script to update ' + linkedScript + '.' : '');
    const state = kernel()?.status;
    const runtime = { idle: 'Ready', busy: 'Running', starting: 'Starting', dead: 'Stopped', restarting: 'Restarting' }[state];
    const savingStatus = saveState === 'failed' ? 'Save failed' : saveState === 'started' ? 'Saving…' :
      panel.context.model.dirty ? 'Unsaved edits' : 'Saved';
    status.textContent = savingStatus + ' · ' + (projectPython ? 'Project .venv' : 'Python 3') + ' · ' +
      (progress || runtime || state || 'Connecting');
    status.classList.toggle('cj-save-failed', saveState === 'failed');
    const numbers = [];
    let count = 0;
    model.cells.forEach((cell, index) => {
      if (!selected.has(cell.id)) return;
      numbers.push(index + 1);
      if (cell.cell_type === 'code') count++;
    });
    hint.hidden = selected.size > 0;
    selection.hidden = !selected.size;
    const caption = (numbers.length === 1 ? 'Cell ' : 'Cells ') + numbers.join(', ') + ' checked' +
      (count < numbers.length ? ' · Text cells won’t run' : '');
    if (summary.textContent !== caption) summary.textContent = summary.title = caption;
    run.hidden = !count;
    run.disabled = !count || busy();
    uncheck.disabled = running;
    run.textContent = 'Run ' + count + ' code cell' + (count === 1 ? '' : 's');
    run.title = 'Run only checked code cells in notebook order. Text cells are skipped.';
    discuss.hidden = !canChat() || selected.size < 2;
    discuss.disabled = Boolean(focus?.proposal);
    discuss.title = focus?.proposal ? 'Review the pending AI suggestion first' : 'Preview the checked cells together';
    stop.hidden = !busy();
    stop.disabled = !busy();
    reset.disabled = busy();
    for (const row of rows.values()) {
      row.play.disabled = busy();
      const cell = row.widget.model.sharedModel;
      row.checkbox.disabled = running;
      row.checkbox.checked = selected.has(cell.id);
      row.ask.disabled = Boolean(focus?.proposal && !row.widget.node.classList.contains('cj-target'));
      row.ask.title = row.ask.disabled ? 'Review the pending AI suggestion first' : row.ask.textContent;
      const info = tracker.state(cell);
      if (!info || cell.cell_type !== 'code') continue;
      const language = languageOf(info.source);
      if (row.language !== language) {
        row.language = language;
        row.number.textContent = row.number.textContent.split('·')[0] + '·  ' + language;
      }
      row.timing.textContent = info.start != null ? 'Running…' : info.stale ? 'May be outdated' : info.saved ? 'Saved output' :
        info.ran ? (info.failed ? 'Failed · ' : 'Ran · ') + info.duration + ' ms' : 'Not run';
      row.timing.title = info.stale ? 'Code or kernel state changed. Review dependencies and rerun to refresh.' :
        info.saved ? 'This result was saved previously. Run this cell to recreate its variables.' : row.timing.textContent;
      row.timing.classList.toggle('cj-warning', Boolean(info.stale || info.failed));
      row.more.textContent = info.failed ? 'Error help…' : 'More…';
    }
  }
  async function execute(ids) {
    if (busy() || leaving) return;
    running = true;
    cancelled = false;
    update();
    try {
      const result = await runSteps(book, commands, ids, () => cancelled || panel.isDisposed, tracker, (number, step, total) => {
        progress = 'Running cell ' + number + (total > 1 ? ' (' + step + '/' + total + ')' : '');
      });
      const remaining = result.skipped ? ' ' + result.skipped + ' skipped.' : '';
      if (cancelled) tell('Run stopped.' + remaining);
      else if (result.failed) tell('Cell ' + result.failed + ' did not finish. Check its output.' + remaining);
      else if (result.completed > 1) tell('Ran ' + result.completed + ' cells in notebook order.');
    }
    catch (error) { tell(error.message); }
    finally { running = false; progress = ''; update(); }
  }
  async function review(target, decision) {
    if (target !== focus || leaving) throw new Error('This suggestion has changed. Open the current one.');
    if (decision === 'apply') {
      if (busy()) throw new Error('Wait for the kernel to finish before applying changes.');
      tracker.edit('AI proposal', () => applyProposal(model, target));
    }
    await api('command', { type: 'review', requestId: target.requestId,
      proposalId: target.proposal?.id, decision });
    const keep = decision === 'dismiss' || (decision === 'apply' && !target.split && target.purpose === 'edit');
    setFocus(keep ? { ...target, proposal: undefined,
      source: decision === 'apply' ? target.proposal.cells[0].source : target.source } : null);
    if (decision === 'apply') tell('Changes applied. Review the new code before running it.');
    if (decision === 'dismiss') tell('Suggestion dismissed. Your cells are unchanged.');
    if (decision === 'end') tell('Chat focus ended.');
  }

  function preview(target) {
    const box = dialog(target.purpose === 'tests' ? 'Review proposed tests' : target.split || target.selection ? 'Review proposed steps' : 'Review cell edit');
    const targets = target.selection ?? [target];
    const cells = targets.map(item => model.cells.find(c => c.id === item.cellId));
    const stale = cells.some((c, i) => !c || c.getSource() !== targets[i].source || c.cell_type !== targets[i].kind ||
      (i > 0 && model.cells.indexOf(c) <= model.cells.indexOf(cells[i - 1])));
    const warning = el('p', stale ? 'This cell changed or was removed. Copy any suggestions you want to keep, then dismiss.' :
      target.purpose === 'tests' ? 'New tests will go below this cell. No code will run.' :
      target.selection ? 'New steps will replace these cells at the first selected position. Intervening cells stay in the notebook. No code will run.' :
        'This change replaces only this cell and clears its old output. No code will run.');
    warning.setAttribute('role', 'status');
    for (const cell of cells) box.append(el('h3', cell ? 'Current cell ' + (model.cells.indexOf(cell) + 1) : 'Cell removed'), el('pre', cell?.getSource() ?? ''));
    target.proposal.cells.forEach((c, i) => box.append(el('h3', 'Step ' + (i + 1) + ' · ' + c.cell_type), el('pre', c.source)));
    const actions = el('div', '', 'cj-actions');
    const decide = decision => async () => {
      apply.disabled = dismiss.disabled = true;
      try { await review(target, decision); box.close(); }
      catch (error) { warning.textContent = error.message; apply.disabled = stale; dismiss.disabled = false; }
    };
    const apply = button(target.purpose === 'tests' ? 'Insert tests' : target.selection ? 'Replace selected cells' :
      target.split ? 'Replace with steps' : 'Apply changes', decide('apply'), 'cj-primary');
    const dismiss = button('Dismiss', decide('dismiss'));
    apply.disabled = stale;
    actions.append(button('Review later', () => box.close()), dismiss, apply);
    box.append(warning, actions);
    box.showModal();
  }

  function setFocus(next) {
    if (next?.requestId === focus?.requestId && next?.proposal?.id === focus?.proposal?.id) return;
    focus = next;
    focusBar.replaceChildren();
    if (focus) {
      focusBar.append(el('span'));
      if (focus.proposal) focusBar.append(button('Review', () => preview(focus), 'cj-primary'));
      else focusBar.append(button('End chat focus', guard(() => review(focus, 'end'))));
    }
    refreshRows();
  }

  function makeRow(widget, cell) {
    const node = el('div', '', 'cj-cellbar');
    const checkbox = el('input');
    checkbox.type = 'checkbox';
    checkbox.checked = selected.has(cell.id);
    checkbox.onchange = () => {
      if (checkbox.checked) selected.add(cell.id);
      else selected.delete(cell.id);
      widget.node.classList.toggle('cj-checked', checkbox.checked);
      update();
    };
    const play = button('▶ Run', () => execute(new Set([cell.id])), 'cj-play', 'Run only this cell');
    checkbox.hidden = cell.cell_type === 'raw';
    play.hidden = cell.cell_type !== 'code';
    const number = el('span', '', 'cj-number');
    const ask = button('Talk to AI', () => {
      if (focus?.proposal) preview(focus);
      else startChat(cell, cell.cell_type === 'raw');
    }, 'cj-talk');
    const timing = el('small', '', 'cj-timing');
    const more = button('More…', () => tools.menu(cell), 'cj-more');
    more.setAttribute('aria-haspopup', 'dialog');
    ask.setAttribute('aria-haspopup', 'dialog');
    node.append(checkbox, play, number, timing, el('span', '', 'cj-spacer'), ask, more);
    node.addEventListener('mousedown', event => event.stopPropagation());
    node.addEventListener('click', event => event.stopPropagation());
    widget.node.prepend(node);
    widget.ready?.then(() => {
      if (rows.has(widget) && widget.node.firstChild !== node) widget.node.prepend(node);
    });
    return { node, play, checkbox, ask, number, widget, timing, more };
  }

  function refreshRows() {
    tracker.sync();
    if (focus) {
      const index = model.cells.findIndex(c => c.id === focus.cellId);
      const label = focus.selection ? focus.selection.length + ' cells' : focus.cellId === 'value' ? 'Variable' :
        index < 0 ? 'Cell removed' : 'Cell ' + (index + 1);
      focusBar.firstChild.textContent = label + ' · ' + (focus.proposal ? 'Suggestion ready' : 'In main chat');
    }
    const widgets = new Set(book.widgets);
    for (const [widget, row] of rows) {
      if (widgets.has(widget)) continue;
      row.node.remove();
      rows.delete(widget);
    }
    const live = new Set();
    book.widgets.forEach((widget, index) => {
      const cell = widget.model.sharedModel;
      live.add(cell.id);
      let row = rows.get(widget);
      if (!row) {
        row = makeRow(widget, cell);
        rows.set(widget, row);
      } else if (row.node.parentNode !== widget.node) widget.node.prepend(row.node);
      const focused = Boolean(cell.id === focus?.cellId || focus?.selection?.some(item => item.cellId === cell.id));
      widget.node.classList.toggle('cj-target', focused);
      widget.node.classList.toggle('cj-checked', selected.has(cell.id));
      row.ask.hidden = !canAsk;
      row.ask.textContent = focused && focus.proposal ? 'Review changes' :
        cell.cell_type === 'raw' ? 'Split with AI…' : 'Talk to AI';
      row.node.setAttribute('role', 'group');
      row.node.setAttribute('aria-label', 'Cell ' + (index + 1) + ' controls');
      row.play.setAttribute('aria-label', 'Run cell ' + (index + 1) + ' only');
      row.more.title = 'More actions for cell ' + (index + 1);
      row.number.textContent = String(index + 1).padStart(2, '0') + '  ·  ' +
        ({ markdown: 'Text', code: languageOf(cell.getSource()), raw: 'Source' }[cell.cell_type] ?? 'Cell');
      row.checkbox.setAttribute('aria-label', 'Select cell ' + (index + 1));
    });
    for (const id of selected) if (!live.has(id)) selected.delete(id);
    update();
  }

  const signals = [
    [book.model.cells.changed, refreshRows], [panel.context.pathChanged, update], [panel.context.saveState, saving],
    [panel.context.model.stateChanged, update], [panel.sessionContext.statusChanged, update],
  ];
  for (const [signal, fn] of signals) signal?.connect(fn);
  refreshRows();
  return {
    startChat,
    get leaving() { return leaving; },
    sync(data) {
      projectPython = data.projectPython;
      workingFolder = data.workingFolder ?? '';
      linkedScript = data.sourceLink?.name;
      reviewScript.hidden = !data.sourceLink?.groups.some(ids => ids.length);
      reviewScript.title = linkedScript ? 'Review changes to ' + linkedScript + ' before writing' : '';
      tools.sync(data.sourceLink);
      if (canAsk !== data.canAsk) { canAsk = data.canAsk; refreshRows(); }
      setFocus(data.focus);
      update();
    },
    dispose() {
      tracker.dispose();
      inspect.dispose();
      resize.disconnect();
      clearTimeout(timeout);
      for (const [signal, fn] of signals) signal?.disconnect(fn);
      header.remove();
      project.remove();
      for (const row of rows.values()) row.node.remove();
      document.body.classList.remove('cj-cards', 'cj-live', 'cj-with-files');
    },
  };
}
