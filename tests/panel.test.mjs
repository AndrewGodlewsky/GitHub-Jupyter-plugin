import { JSDOM } from 'jsdom';
import { YNotebook } from '@jupyter/ydoc';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { appendDrafts, shareData, attach } from '../panel/bridge.mjs';
import { Drafts } from '../src/notebook.mjs';

test('real Jupyter shared model keeps edits and inserts each Copilot cell once', t => {
  const model = YNotebook.create();
  t.after(() => model.dispose());
  const drafts = new Drafts();
  drafts.append([{ kind: 'code', source: 'x = 1' }]);
  appendDrafts(model, drafts.pending);
  model.cells[0].setSource('x = 42');
  drafts.append([{ kind: 'markdown', source: '# Inspect' }, { kind: 'code', source: 'x' }]);
  const ids = appendDrafts(model, drafts.pending);
  appendDrafts(model, drafts.pending);
  assert.deepEqual(model.cells.map(cell => cell.getSource()), ['x = 42', '# Inspect', 'x']);
  assert.deepEqual(model.cells.map(cell => cell.id), ids);
  assert.deepEqual(model.cells[2].getOutputs(), []);
  assert.equal(model.cells[2].execution_count, null);
  assert.deepEqual(shareData(model.cells[0]), { source: 'x = 42', output: '' });
});

test('Ask preview only includes bounded plain text', () => {
  const cell = { getSource: () => 'x', getOutputs: () => [
    { data: { 'image/png': 'private', 'text/html': '<script>', 'text/plain': ['ok'] } },
    { traceback: ['\x1b[31mError\x1b[0m'] },
  ] };
  assert.deepEqual(shareData(cell), { source: 'x', output: 'ok\nError' });
  assert.deepEqual(shareData(cell, false), { source: 'x', output: '' });
  assert.equal(shareData({ ...cell, getOutputs: () => [{ text: 'x'.repeat(6000) }] }).output.length, 4000);
});

test('bridge waits for the matching notebook, acknowledges inserts and detaches with the panel', async t => {
  const dom = new JSDOM('<div id="tools"></div>');
  globalThis.document = dom.window.document;
  t.after(() => { delete globalThis.document; dom.window.close(); });
  const drafts = new Drafts();
  drafts.append([{ kind: 'code', source: '42' }]);
  const model = YNotebook.create();
  t.after(() => model.dispose());
  const toolbar = document.getElementById('tools');
  let dispose;
  const panel = { context: { path: 'One.ipynb', ready: Promise.resolve(), pathChanged: { connect() {} } },
    content: { model: { sharedModel: model } }, toolbar: { node: toolbar },
    disposed: { connect(fn) { dispose = fn; } } };
  let path = 'Other.ipynb';
  const api = async (route, action) => {
    if (route === 'drafts') return { path, canAsk: true, cells: drafts.pending };
    assert.equal(action.type, 'ack');
    drafts.acknowledge(action.ids);
  };
  await attach(panel, api);
  dispose();
  assert.equal(model.cells.length, 0);
  path = panel.context.path;
  await attach(panel, api);
  dispose();
  assert.equal(model.cells.length, 1);
  assert.equal(drafts.pending.length, 0);
  assert.equal(toolbar.children.length, 0);
});

test('launcher handles untrusted filenames as text and stays idle until Start', async t => {
  const dom = new JSDOM(await readFile('panel/index.html', 'utf8'), { runScripts: 'outside-only' });
  const { window } = dom;
  t.after(() => window.close());
  const requests = [];
  window.fetch = async route => {
    requests.push(route);
    return { json: async () => ({ name: 'Demo', directory: 'folder', files: ['<img src=x>.ipynb'], cells: [] }) };
  };
  await window.eval(await readFile('panel/app.js', 'utf8'));
  assert.deepEqual(requests, ['state', 'drafts']);
  assert.equal(window.document.querySelector('#files img'), null);
  assert.equal(window.document.querySelector('#files button').textContent, '<img src=x>.ipynb');
  window.document.querySelector('#files button').click();
  assert.equal(window.document.querySelector('#name').readOnly, true);
  assert.deepEqual(requests, ['state', 'drafts']);
});
