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

test('launcher handles untrusted filenames as text and explains in-place edits before opening', async t => {
  const dom = new JSDOM(await readFile('panel/index.html', 'utf8'), { runScripts: 'outside-only' });
  const { window } = dom;
  t.after(() => window.close());
  const requests = [];
  window.fetch = async route => {
    requests.push(route);
    return { json: async () => ({ name: 'Demo', directory: 'folder', root: 'folder', folder: '',
      files: [{ kind: 'notebook', name: '<img src=x>.ipynb' }], cells: [] }) };
  };
  await window.eval(await readFile('panel/app.js', 'utf8'));
  assert.deepEqual(requests, ['state', 'drafts']);
  assert.equal(window.document.querySelector('#files img'), null);
  assert.equal(window.document.querySelector('#files button').textContent, '<img src=x>.ipynb');
  window.document.querySelector('#files button').click();
  assert.equal(window.document.querySelector('#name').readOnly, true);
  assert.equal(window.document.querySelector('#launch').textContent, 'Open notebook');
  assert.match(window.document.querySelector('#destination').textContent, /directly/);
  assert.deepEqual(requests, ['state', 'drafts']);
});

test('launcher recovers, previews local and AI choices, and creates only on explicit submit', async t => {
  const { window } = new JSDOM(await readFile('panel/index.html', 'utf8'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  const find = id => window.document.getElementById(id);
  const commands = [];
  let attempts = 0;
  window.fetch = async (route, options) => {
    if (++attempts === 1) throw new Error('Offline');
    if (route === 'command') {
      commands.push(JSON.parse(options.body));
      return { ok: false, json: async () => ({ error: 'Test failure' }) };
    }
    return { json: async () => ({ name: 'Demo', root: 'root', folder: '', canAsk: true,
      files: [{ kind: 'file', name: 'plot.py' }, { kind: 'notebook', name: 'plot.ipynb' }], cells: [] }) };
  };
  await window.eval(await readFile('panel/app.js', 'utf8'));
  assert.equal(find('retry').disabled, false);
  await find('retry').onclick();
  assert.equal(find('error').textContent, '');
  assert.equal(find('retry').hidden, true);
  assert.equal(find('method').hidden, true);
  find('name').value = 'My draft';
  find('name').oninput();
  find('example').click();
  assert.equal(find('launch').textContent, 'Create example notebook');
  find('reset').click();
  assert.equal(find('name').value, 'My draft');
  find('files').firstChild.click();
  assert.equal(find('method').hidden, false);
  assert.match(find('destination').textContent, /keep both/);
  assert.equal(find('local').checked, true);
  find('split').click();
  assert.equal(find('launch').textContent, 'Create & preview for AI');
  assert.match(find('hint').textContent, /cancel sharing/);
  assert.equal(commands.length, 0);
  find('launch').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands, [{ type: 'start', folder: '', mode: 'split', name: 'plot (1)', source: 'plot.py' }]);
  assert.equal(find('destination').querySelector('bdi').textContent, 'plot (1).ipynb');
  assert.equal(find('existing').hidden, false);
  find('existing').click();
  assert.equal(find('launch').textContent, 'Open notebook');
  assert.equal(find('destination').querySelector('bdi').textContent, 'plot.ipynb');
  find('duplicate').click();
  assert.equal(find('launch').textContent, 'Create and open copy');
  assert.equal(find('destination').querySelector('bdi').textContent, 'plot copy.ipynb');
  assert.equal(commands.length, 1);
  find('launch').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands[1], { type: 'start', folder: '', mode: 'duplicate', name: 'plot copy', source: 'plot.ipynb' });
});

test('launcher navigates, filters, refreshes and submits the selected file only on Create', async t => {
  const { window } = new JSDOM(await readFile('panel/index.html', 'utf8'), { runScripts: 'outside-only' });
  t.after(() => window.close());
  const find = selector => window.document.querySelector(selector);
  const commands = [];
  const folder = 'Data #1';
  const files = [{ kind: 'file', name: 'My sales.csv' }, { kind: 'link', name: 'link' }];
  window.fetch = async (route, options) => {
    if (route === 'command') {
      commands.push(JSON.parse(options.body));
      return { ok: false, json: async () => ({ error: 'Test failure' }) };
    }
    if (route === 'drafts') return { json: async () => ({ cells: [] }) };
    const home = route === 'state';
    if (!home) assert.equal(route, 'state?folder=Data%20%231');
    return { json: async () => ({ name: 'Demo', directory: home ? '/root' : '/root/' + folder, root: 'root',
      folder: home ? '' : folder, files: home ? [{ name: folder, kind: 'folder' }] : files }) };
  };
  await window.eval(await readFile('panel/app.js', 'utf8'));
  assert.ok(find('#up').disabled);
  await find('#files button').onclick();
  assert.equal(find('#crumbs [aria-current]').textContent, folder);
  assert.equal(find('#directory').textContent, '/root/' + folder);
  assert.ok(find('[data-kind="link"]').disabled);
  find('#search').value = 'SALES';
  find('#search').oninput();
  assert.equal(find('#files').children.length, 1);
  find('#files button').click();
  assert.equal(find('#name').value, 'My sales');
  assert.equal(find('#name').readOnly, false);
  find('#name').value = 'My analysis';
  const refresh = detail => window.document.dispatchEvent(new window.CustomEvent('cj-files', { detail }));
  refresh(files);
  assert.equal(find('#files [aria-pressed="true"]').textContent, 'My sales.csv');
  assert.equal(commands.length, 0);
  find('#launch').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(commands, [{ type: 'start', mode: 'file', name: 'My analysis', folder, source: 'My sales.csv' }]);
  assert.equal(find('#error').textContent, 'Test failure');
  refresh([]);
  assert.equal(find('#name').value, 'Demo');
  assert.match(find('#error').textContent, /no longer available/);
  await find('#up').onclick();
  assert.equal(find('#search').value, '');
  assert.equal(find('#files').dataset.folder, '');
  await find('#files button').onclick();
  await find('#crumbs button').onclick();
  assert.ok(find('#up').disabled);
});
