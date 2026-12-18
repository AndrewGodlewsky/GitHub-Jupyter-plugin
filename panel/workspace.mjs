// Keep Jupyter's live editors and output widgets. Controls refer to stable cell
// IDs because cell indices change when users insert, move or delete a step.
export function applyProposal(model, focus) {
  const index = model.cells.findIndex(c => c.id === focus.cellId);
  const cell = model.cells[index];
  if (!cell || cell.cell_type !== focus.kind || cell.getSource() !== focus.source) {
    throw new Error('This cell changed or was removed. Dismiss the proposal and share the current version.');
  }
  const changes = focus.proposal.cells;
  model.transact(() => {
    if (!focus.split && cell.cell_type === changes[0].cell_type) {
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

export async function runSteps(book, commands, ids, cancelled = () => false) {
  const steps = book.model.sharedModel.cells.filter(c => ids.has(c.id) && c.cell_type === 'code')
    .map(cell => ({ cell, source: cell.getSource() }));
  for (const { cell, source } of steps) {
    if (cancelled()) break;
    const index = book.model.sharedModel.cells.indexOf(cell);
    if (index < 0 || cell.getSource() !== source) throw new Error('A selected step changed. Review it before running again.');
    book.deselectAll();
    book.activeCellIndex = index;
    if (book.activeCell?.model.sharedModel !== cell) throw new Error('Could not select this step.');
    if (await commands.execute('notebook:run-cell') !== true) break;
  }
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

function confirmSwitch() {
  const box = dialog('Save and switch files?');
  box.append(el('p', 'Switching stops this kernel, clears its variables and ends cell chat. Your current notebook will be saved first.'));
  const actions = el('div', '', 'cj-actions');
  actions.append(button('Cancel', () => box.close()), button('Save and switch', () => box.close('switch'), 'cj-primary'));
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
  const note = el('div', '', 'cj-note');
  note.setAttribute('role', 'status');
  const message = el('span');
  const focusBar = el('div', '', 'cj-focus');
  let focus, canAsk = false, running = false, cancelled = false, leaving = false, classic = false;
  let timeout;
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
  const save = guard(async () => {
    await panel.context.save();
    tell('Notebook saved');
  });

  function layout() {
    document.documentElement.style.setProperty('--cj-top', header.offsetHeight + 'px');
    document.body.classList.toggle('cj-with-files', !project.hidden);
    app.shell.fit?.();
    app.shell.update?.();
  }
  function files(show) {
    if (show && !project.src) project.src = new URL('files.html', import.meta.url);
    project.hidden = !show;
    filesButton.setAttribute('aria-expanded', String(show));
    layout();
  }
  const filesButton = button('Files', () => files(project.hidden));
  const view = button('Classic Jupyter', () => {
    classic = !classic;
    document.body.classList.toggle('cj-cards', !classic);
    view.textContent = classic ? 'Cell view' : 'Classic Jupyter';
    panel.toolbar[classic ? 'show' : 'hide']?.();
    layout();
  });
  const run = button('▶  Run selected', () => execute(selected), 'cj-primary');
  const stop = button('■', guard(async () => {
    cancelled = true;
    await command('interrupt-kernel');
  }), '', 'Interrupt execution');
  const reset = button('↻', guard(() => command('restart-kernel')), '', 'Restart kernel and clear variables');
  identity.append(logo, title, filesButton, button('Save .ipynb', save, 'cj-outline'), view);
  bar.append(button('+ Code', add('code')), button('+ Text', add('markdown')), run, el('span', '', 'cj-spacer'), stop, reset);
  note.append(message, focusBar);
  header.append(identity, bar, note);
  document.body.append(header, project);
  document.body.classList.add('cj-cards', 'cj-live');
  panel.toolbar.hide?.();
  const resize = new ResizeObserver(layout);
  resize.observe(header);
  files(window.innerWidth >= 870);

  project.switchNotebook = async action => {
    if (busy() || leaving) throw new Error('Wait for the current run to finish.');
    if (focus?.proposal) throw new Error('Review or dismiss the AI proposal first.');
    if (!await confirmSwitch()) return;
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

  function update() {
    name.textContent = panel.context.path + (panel.context.model.dirty ? ' •' : '');
    status.textContent = 'Python 3  ·  ' + (running ? 'Running' : kernel()?.status ?? 'Connecting');
    run.disabled = !selected.size || busy();
    run.textContent = '▶  Run selected' + (selected.size ? ' (' + selected.size + ')' : '');
    stop.disabled = !busy();
    reset.disabled = running;
    for (const row of rows.values()) row.play.disabled = busy();
  }
  async function execute(ids) {
    if (busy() || leaving) return;
    running = true;
    cancelled = false;
    update();
    try { await runSteps(book, commands, ids, () => cancelled || panel.isDisposed); }
    catch (error) { tell(error.message); }
    finally { running = false; update(); }
  }
  async function review(target, decision) {
    if (target !== focus || leaving) throw new Error('This suggestion has changed. Open the current one.');
    if (decision === 'apply') {
      if (busy()) throw new Error('Wait for the kernel to finish before applying changes.');
      applyProposal(model, target);
    }
    await api('command', { type: 'review', requestId: target.requestId,
      proposalId: target.proposal?.id, decision });
    setFocus(null);
    if (decision === 'apply') tell('Changes applied. Review the new code before running it.');
  }

  function preview(target) {
    const box = dialog(target.split ? 'Review proposed steps' : 'Review cell edit');
    const cell = model.cells.find(c => c.id === target.cellId);
    const stale = !cell || cell.getSource() !== target.source || cell.cell_type !== target.kind;
    const warning = el('p', stale ? 'This cell changed or was removed. Copy any suggestions you want to keep, then dismiss.' :
      'Apply replaces only this cell and clears its old output. No code will run.');
    warning.setAttribute('role', 'status');
    box.append(el('h3', 'Current cell'), el('pre', cell?.getSource() ?? 'Cell removed'));
    target.proposal.cells.forEach((c, i) => box.append(el('h3', 'Step ' + (i + 1) + ' · ' + c.cell_type), el('pre', c.source)));
    const actions = el('div', '', 'cj-actions');
    const decide = decision => async () => {
      apply.disabled = dismiss.disabled = true;
      try { await review(target, decision); box.close(); }
      catch (error) { warning.textContent = error.message; apply.disabled = stale; dismiss.disabled = false; }
    };
    const apply = button('Apply changes', decide('apply'), 'cj-primary');
    const dismiss = button('Dismiss', decide('dismiss'));
    apply.disabled = stale;
    actions.append(button('Close', () => box.close()), dismiss, apply);
    box.append(warning, actions);
    box.showModal();
  }

  function setFocus(next) {
    if (next?.requestId === focus?.requestId && next?.proposal?.id === focus?.proposal?.id) return;
    focus = next;
    focusBar.replaceChildren();
    if (focus) {
      const index = model.cells.findIndex(c => c.id === focus.cellId);
      const label = index < 0 ? 'Cell removed' : 'Cell ' + (index + 1);
      focusBar.append(el('span', label + ' · ' + (focus.proposal ? 'Suggestion ready' : 'In main chat')));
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
    const play = button('▶', () => execute(new Set([cell.id])), 'cj-play', 'Run just this cell');
    checkbox.hidden = play.hidden = cell.cell_type !== 'code';
    const number = el('span', '', 'cj-number');
    const ask = button('Talk to AI', () => {
      if (focus?.proposal) preview(focus);
      else share(cell, cell.cell_type === 'raw');
    }, 'cj-talk');
    const clear = button('Clear', () => {
      cell.setOutputs([]);
      cell.execution_count = null;
    }, '', 'Clear output');
    clear.hidden = cell.cell_type !== 'code';
    const remove = button('×', guard(async () => {
      const index = model.cells.indexOf(cell);
      if (index < 0 || busy()) return;
      book.deselectAll();
      book.activeCellIndex = index;
      if (book.activeCell?.model.sharedModel === cell) await command('delete-cell');
    }), 'cj-remove', 'Delete this cell');
    node.append(checkbox, play, number, el('span', '', 'cj-spacer'), ask, clear, remove);
    node.addEventListener('mousedown', event => event.stopPropagation());
    node.addEventListener('click', event => event.stopPropagation());
    widget.node.prepend(node);
    widget.ready?.then(() => {
      if (rows.has(widget) && widget.node.firstChild !== node) widget.node.prepend(node);
    });
    return { node, play, checkbox, ask, number, widget };
  }

  function refreshRows() {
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
      const focused = cell.id === focus?.cellId;
      widget.node.classList.toggle('cj-target', focused);
      widget.node.classList.toggle('cj-checked', selected.has(cell.id));
      row.ask.hidden = !canAsk;
      row.ask.textContent = focused && focus.proposal ? 'Review changes' : 'Talk to AI';
      row.number.textContent = String(index + 1).padStart(2, '0') + '  ·  ' +
        ({ markdown: 'Text', code: 'Code', raw: 'Source' }[cell.cell_type] ?? 'Cell');
      row.checkbox.setAttribute('aria-label', 'Select code cell ' + (index + 1));
    });
    for (const id of selected) if (!live.has(id)) selected.delete(id);
    update();
  }

  const signals = [
    [book.model.cells.changed, refreshRows], [panel.context.pathChanged, update],
    [panel.context.model.stateChanged, update], [panel.sessionContext.statusChanged, update],
  ];
  for (const [signal, fn] of signals) signal?.connect(fn);
  refreshRows();
  return {
    get leaving() { return leaving; },
    sync(data) {
      if (canAsk !== data.canAsk) { canAsk = data.canAsk; refreshRows(); }
      setFocus(data.focus);
      update();
    },
    dispose() {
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
