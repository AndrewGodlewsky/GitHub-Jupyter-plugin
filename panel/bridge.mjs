import { footer } from './footer.mjs';
import { mountWorkspace } from './workspace.mjs';

// This module runs inside Notebook 7. Use the shared document so Jupyter
// handles undo, selection, collaborative changes, rendering and autosave.
export function appendDrafts(model, cells) {
  const existing = new Set(model.cells.map(cell => cell.id));
  const missing = cells.filter(cell => !existing.has(cell.id));
  if (missing.length) model.insertCells(model.cells.length, missing);
  return cells.map(cell => cell.id);
}

export function shareData(cell, includeOutput = true) {
  const source = cell.getSource();
  if (source.length > 50000) throw new Error('Choose a cell under 50,000 characters.');
  const output = (includeOutput ? cell.getOutputs?.() ?? [] : []).map(item => {
    const text = item.text ?? item.traceback?.join('\n') ?? item.data?.['text/plain'] ?? '';
    return Array.isArray(text) ? text.join('') : String(text);
  }).join('\n').replace(/\x1b\[[0-9;]*m/g, '').slice(-4000);
  return { source, output };
}

async function request(route, action) {
  const res = await fetch(new URL(route, import.meta.url), action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
    body: JSON.stringify(action),
  } : {});
  const data = await res.json();
  if (!res.ok) throw new Error(data.error);
  return data;
}

const splitModes = {
  'Logical steps': 'Separate setup, transformations, checks and outputs.',
  'By function': 'Give each function its own cell, with imports and example calls separate.',
  Explain: 'Explain each step in a preceding Markdown cell.',
  Debug: 'Include intermediate displays, assertions and diagnostic cells.',
  'Deep dive': 'Decompose complex statements into smaller operations and display intermediate values.',
};

export function showShare(cell, split, api, options = {}) {
  if (!cell) return;
  const cells = options.cells ?? [cell];
  let snapshots;
  try {
    snapshots = cells.map(item => ({ ...shareData(item), cellId: item.id, kind: item.cell_type }));
  } catch (error) { window.alert(error.message); return; }
  const fromFile = options.fileSource !== undefined;
  if (fromFile) snapshots[0].source = options.fileSource;
  const numbers = options.numbers ?? [];
  const dialog = document.createElement('dialog');
  dialog.className = 'cj-modal';
  const heading = document.createElement('h2');
  heading.textContent = (options.title ?? (split ? 'Split with AI' : 'Talk to AI')) +
    (fromFile ? ' · ' + options.fileName : numbers[0] ? ' · ' + (numbers.length > 1 ? 'Cells ' : 'Cell ') + numbers.join(', ') : '');
  dialog.setAttribute('aria-label', heading.textContent);
  const help = document.createElement('p');
  const intent = {
    discuss: 'Copilot will answer in main chat. No cells will change.',
    tests: 'Review the proposed tests before inserting them below this cell.',
    combine: 'Review one replacement for these cells before applying it.',
    reorganize: 'Review the proposed order and code before replacing these cells.',
  };
  const output = document.createElement('label');
  const include = document.createElement('input');
  include.type = 'checkbox';
  include.checked = footer?.settings.includeOutput ?? true;
  output.append(include, ' Include text output with this message');
  output.hidden = !snapshots.some(item => item.output);
  const payload = () => snapshots.map(item => ({ ...item, output: include.checked ? item.output : '' }));
  const previewLabel = document.createElement('h3');
  previewLabel.textContent = 'What Copilot will receive';
  const preview = document.createElement('pre');
  const renderPreview = () => {
    preview.textContent = payload().map((item, i) => (cells.length > 1 ? 'Cell ' + (numbers[i] || i + 1) + ' · ' + item.kind + '\n' : '') +
      item.source + (item.output ? '\n\nOutput\n' + item.output : '')).join('\n\n');
  };
  include.onchange = renderPreview;
  renderPreview();
  const prompt = document.createElement('label');
  prompt.textContent = 'Message to Copilot';
  const message = document.createElement('textarea');
  message.maxLength = 2000;
  message.rows = 3;
  message.placeholder = split ? 'Optional, e.g. show the result after each transformation' : 'Ask a question or describe a change…';
  message.setAttribute('aria-label', 'Message to Copilot');
  message.value = options.message ?? '';
  prompt.append(message);
  const option = document.createElement('label');
  const steps = document.createElement('input');
  steps.type = 'checkbox';
  steps.checked = split && (!options.purpose || options.purpose === 'edit');
  steps.disabled = cell.cell_type === 'raw';
  option.append(steps, ' Split into small runnable Python steps');
  option.hidden = Boolean(options.title || split);
  const mode = document.createElement('select');
  mode.setAttribute('aria-label', 'How to split');
  for (const name of Object.keys(splitModes)) {
    const entry = document.createElement('option');
    entry.textContent = name;
    mode.append(entry);
  }
  const splitLabel = document.createElement('label');
  splitLabel.append('Split style ', mode);
  const describe = () => {
    splitLabel.hidden = !steps.checked;
    send.textContent = steps.checked ? 'Send to Copilot for splitting' : 'Send to chat';
    help.textContent = (steps.checked ? splitModes[mode.value] +
      ' Send the preview to Copilot, then review the Python cells here. Nothing runs automatically.' :
      intent[options.purpose] ?? 'Send a message now, or leave it blank and continue in main chat. You review edits before they apply.') +
      (options.replacing ? ' Sending changes which cell your chat follows.' : '');
  };
  steps.onchange = mode.onchange = describe;
  const problem = document.createElement('p');
  problem.setAttribute('role', 'alert');
  const actions = document.createElement('div');
  actions.className = 'cj-actions';
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.onclick = () => dialog.close();
  const send = document.createElement('button');
  describe();
  send.className = 'cj-primary';
  send.onclick = async () => {
    send.disabled = true;
    cancel.disabled = true;
    send.textContent = 'Sending…';
    dialog.oncancel = event => event.preventDefault();
    try {
      if (options.isCurrent?.() === false || cells.some((c, i) => c.getSource() !== (fromFile ? '' : snapshots[i].source))) {
        throw new Error('The selected cells changed. Close and preview them again.');
      }
      if (steps.checked && !snapshots[0].source.trim()) throw new Error('This cell is empty. Paste code first or choose Split a file with AI.');
      const instruction = (steps.checked ? splitModes[mode.value] + '\n' : '') + message.value.trim();
      const included = payload();
      await api('command', { type: 'ask', ...included[0], purpose: options.purpose,
        selection: cells.length > 1 ? included : undefined, instruction, split: steps.checked, fromFile });
      dialog.close();
      options.sent?.(steps.checked);
    } catch (error) {
      problem.textContent = error.message;
      send.disabled = cancel.disabled = false;
      describe();
      dialog.oncancel = null;
    }
  };
  dialog.onclose = () => dialog.remove();
  actions.append(cancel, send);
  dialog.append(heading, option, splitLabel, help, prompt, previewLabel, output, preview, problem, actions);
  document.body.append(dialog);
  dialog.showModal();
}

export async function attach(panel, api = request) {
  await panel.context.ready;
  await footer?.ready;
  const model = panel.content.model.sharedModel;
  const button = document.createElement('button');
  button.textContent = 'Talk to AI';
  button.id = 'cj-ask';
  button.className = 'jp-ToolbarButtonComponent';
  button.title = 'Preview the active cell and text output before sending to Copilot';
  const share = (cell, split = false, options) => showShare(cell, split || cell?.cell_type === 'raw', api, options);
  button.onclick = () => {
    const cell = panel.content.activeCell?.model.sharedModel;
    if (cell) (workspace?.startChat ?? share)(cell, cell.cell_type === 'raw');
  };
  button.hidden = true;
  panel.toolbar.node.append(button);
  footer?.connect(panel);
  const workspace = globalThis.window?.jupyterapp && mountWorkspace(panel, window.jupyterapp, api, share);
  let prompted;
  let timer, offline = false;
  const poll = async () => {
    if (panel.isDisposed) return;
    try {
      if (workspace?.leaving) return;
      const data = await api('drafts');
      const { cells, canAsk, path, splitId } = data;
      if (panel.isDisposed || workspace?.leaving || path !== panel.context.path) return;
      if (offline) { footer?.record('recovered'); offline = false; }
      button.hidden = !canAsk;
      button.disabled = Boolean(data.focus?.proposal);
      workspace?.sync(data);
      if (canAsk && splitId && prompted !== splitId) {
        const cell = model.cells.find(c => c.id === splitId);
        if (cell) {
          prompted = splitId;
          (workspace?.startChat ?? share)(cell, true);
          await api('command', { type: 'previewed', cellId: splitId });
        }
      }
      if (cells.length) {
        const ids = appendDrafts(model, cells);
        await api('command', { type: 'ack', ids });
      }
      button.title = 'Preview the active cell and text output before sending to Copilot';
    } catch {
      if (!offline) { footer?.record('offline'); offline = true; }
      button.title = 'Copilot connection interrupted. Retrying…';
    } finally {
      if (!panel.isDisposed) timer = setTimeout(poll, 1200);
    }
  };
  panel.context.pathChanged.connect((_, path) => {
    api('command', { type: 'rename', path }).catch(() => {});
  });
  panel.disposed.connect(() => { clearTimeout(timer); workspace?.dispose(); button.remove(); });
  await poll();
}

async function connect() {
  // --expose-app-in-browser supplies the application just before app.start().
  for (let i = 0; i < 600; i++) {
    const app = window.jupyterapp;
    if (app) {
      await app.restored;
      const panel = app.shell.currentWidget;
      if (panel?.context && panel.content?.model?.sharedModel) return attach(panel);
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw new Error('Notebook did not initialize.');
}

if (typeof window !== 'undefined') connect().catch(() => {
  footer?.record('bridgeError');
  const notice = document.createElement('p');
  notice.textContent = 'Copilot could not connect to the notebook. Save your work and reopen the canvas.';
  document.body.prepend(notice);
});
