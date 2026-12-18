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
    snapshots = cells.map(item => ({ ...shareData(item, footer?.settings.includeOutput), cellId: item.id, kind: item.cell_type }));
  } catch (error) { window.alert(error.message); return; }
  const [data] = snapshots;
  const dialog = document.createElement('dialog');
  dialog.className = 'cj-modal';
  const heading = document.createElement('h2');
  heading.textContent = options.title ?? (split ? 'Split with AI' : 'Talk to AI');
  dialog.setAttribute('aria-label', heading.textContent);
  const help = document.createElement('p');
  help.textContent = 'Review what will be sent to your main Copilot chat. You decide whether to apply any suggested changes.';
  const preview = document.createElement('pre');
  preview.textContent = snapshots.map((item, i) => (cells.length > 1 ? 'Selection ' + (i + 1) + ' · ' + item.kind + '\n' : '') +
    item.source + (item.output ? '\n\nOutput\n' + item.output : '')).join('\n\n');
  const message = document.createElement('textarea');
  message.maxLength = 2000;
  message.rows = 3;
  message.placeholder = 'Optional message, or continue in main chat…';
  message.setAttribute('aria-label', 'Message to Copilot');
  message.value = options.message ?? '';
  const option = document.createElement('label');
  const steps = document.createElement('input');
  steps.type = 'checkbox';
  steps.checked = split && (!options.purpose || options.purpose === 'edit');
  steps.disabled = cell.cell_type === 'raw';
  option.append(steps, ' Split into small runnable Python steps');
  option.hidden = Boolean(options.purpose && options.purpose !== 'edit');
  const mode = document.createElement('select');
  mode.setAttribute('aria-label', 'How to split');
  for (const name of Object.keys(splitModes)) {
    const entry = document.createElement('option');
    entry.textContent = name;
    mode.append(entry);
  }
  mode.hidden = !steps.checked;
  steps.onchange = () => { mode.hidden = !steps.checked; };
  const actions = document.createElement('div');
  actions.className = 'cj-actions';
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.onclick = () => dialog.close();
  const send = document.createElement('button');
  send.textContent = 'Send to chat';
  send.className = 'cj-primary';
  send.onclick = async () => {
    send.disabled = true;
    try {
      if (cells.some((c, i) => c.getSource() !== snapshots[i].source)) throw new Error('Cell changed. Close and preview it again.');
      const instruction = (steps.checked ? splitModes[mode.value] + '\n' : '') + message.value.trim();
      await api('command', { type: 'ask', ...data, purpose: options.purpose,
        selection: cells.length > 1 ? snapshots : undefined, instruction, split: steps.checked });
      dialog.close();
    } catch (error) { help.textContent = error.message; send.disabled = false; }
  };
  dialog.onclose = () => dialog.remove();
  actions.append(cancel, send);
  dialog.append(heading, help, preview, option, mode, message, actions);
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
  button.onclick = () => share(panel.content.activeCell?.model.sharedModel);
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
      workspace?.sync(data);
      if (canAsk && splitId && prompted !== splitId) {
        const cell = model.cells.find(c => c.id === splitId);
        if (cell) {
          prompted = splitId;
          share(cell, true);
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
