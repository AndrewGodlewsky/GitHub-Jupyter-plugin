import { footer } from './footer.mjs';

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

function showShare(panel) {
  const cell = panel.content.activeCell?.model.sharedModel;
  if (!cell) return;
  let data;
  try { data = shareData(cell, footer?.settings.includeOutput); } catch (error) { window.alert(error.message); return; }
  const dialog = document.createElement('dialog');
  const heading = document.createElement('strong');
  heading.textContent = data.output ? 'Send this cell and text output to Copilot?' : 'Send this cell to Copilot?';
  const preview = document.createElement('pre');
  preview.style.cssText = 'max-height:45vh;max-width:75vw;overflow:auto;white-space:pre-wrap';
  preview.textContent = data.source + (data.output ? '\n\nOutput\n' + data.output : '');
  const cancel = document.createElement('button');
  cancel.textContent = 'Cancel';
  cancel.onclick = () => dialog.close();
  const send = document.createElement('button');
  send.textContent = 'Send to chat';
  send.onclick = async () => {
    send.disabled = true;
    try {
      await request('command', { type: 'ask', ...data });
      dialog.close();
    } catch { heading.textContent = 'Could not send this cell. Check the Copilot session.'; send.disabled = false; }
  };
  dialog.onclose = () => dialog.remove();
  dialog.append(heading, preview, cancel, send);
  document.body.append(dialog);
  dialog.showModal();
}

export async function attach(panel, api = request) {
  await panel.context.ready;
  await footer?.ready;
  const model = panel.content.model.sharedModel;
  const button = document.createElement('button');
  button.textContent = 'Ask Copilot';
  button.id = 'cj-ask';
  button.className = 'jp-ToolbarButtonComponent';
  button.title = 'Preview the active cell and text output before sending to Copilot';
  button.onclick = () => showShare(panel);
  button.hidden = true;
  panel.toolbar.node.append(button);
  footer?.connect(panel);
  let timer, offline = false;
  const poll = async () => {
    if (panel.isDisposed) return;
    try {
      const { cells, canAsk, path } = await api('drafts');
      if (panel.isDisposed || path !== panel.context.path) return;
      if (offline) { footer?.record('recovered'); offline = false; }
      button.hidden = !canAsk;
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
  panel.disposed.connect(() => { clearTimeout(timer); button.remove(); });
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
