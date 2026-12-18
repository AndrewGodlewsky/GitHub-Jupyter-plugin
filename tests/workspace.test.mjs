import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YNotebook } from '@jupyter/ydoc';
import { JSDOM } from 'jsdom';
import { Drafts, openDocument } from '../src/notebook.mjs';
import { startServer } from '../src/server.mjs';
import { chatPrompt } from '../src/canvas.mjs';
import { applyProposal, mountWorkspace, runSteps } from '../panel/workspace.mjs';
import { showShare } from '../panel/bridge.mjs';

const code = source => ({ kind: 'code', source });
function notebook(t) {
  const drafts = new Drafts();
  drafts.append([code('a = 1'), code('b = 2'), code('a + b')]);
  const model = YNotebook.create();
  t.after(() => model.dispose());
  model.insertCells(0, drafts.pending);
  return model;
}
async function temp(t) {
  const dir = await mkdtemp(join(tmpdir(), 'copilot-cells-'));
  t.after(() => rm(dir, { force: true, recursive: true }));
  return dir;
}

test('Split with AI uses a raw local copy, waits for consent and routes one proposal to the right instance', async t => {
  const directory = await temp(t);
  const source = 'walkthrough.js';
  const text = 'const x = 4;\nconsole.log(x * 2)';
  await writeFile(join(directory, source), text);
  const prompts = [];
  const server = await startServer({ directory, launch: async () => ({ close() {} }),
    send: (data, focus) => prompts.push(chatPrompt('demo', data, focus)) });
  t.after(() => server.close());
  const post = action => fetch(server.url + 'command', { method: 'POST', body: JSON.stringify(action),
    headers: { 'content-type': 'application/json', 'x-notebook': '1' } });
  const poll = async () => (await fetch(server.url + 'drafts')).json();
  assert.ok((await post({ type: 'start', mode: 'split', name: 'Steps', source })).ok);
  const initial = await poll();
  const { cells } = JSON.parse(await readFile(join(directory, initial.path), 'utf8'));
  assert.equal(cells[0].cell_type, 'raw');
  assert.equal(cells[0].source, text);
  assert.equal(cells[0].id, initial.splitId);
  assert.deepEqual(prompts, []);
  assert.ok((await post({ type: 'previewed', cellId: initial.splitId })).ok);
  assert.equal((await poll()).splitId, undefined);
  assert.ok((await post({ type: 'ask', cellId: cells[0].id, kind: 'raw', source: text, output: '',
    split: true, instruction: 'Explain multiplication' })).ok);
  const { requestId } = (await poll()).focus;
  assert.ok(prompts[0].includes(requestId));
  assert.match(prompts[0], /Explain multiplication/);
  assert.match(prompts[0], /Split this source/);
  assert.throws(() => new Drafts().propose(requestId, [code('bad')]), /expired/);
  assert.throws(() => server.drafts.propose(requestId, [{ kind: 'markdown', source: 'oops' }]), /Python/);
  assert.throws(() => server.drafts.propose(requestId, [code(text), code('   ')]), /at least two/);
  server.drafts.propose(requestId, [code('x = 4'), code('x * 2')]);
  const { focus } = await poll();
  assert.deepEqual((await poll()).cells, []);
  assert.equal((await post({ type: 'leave', path: initial.path })).status, 400);
  assert.equal((await post({ type: 'review', requestId, decision: 'apply', proposalId: 'other' })).status, 400);
  const model = notebook(t);
  model.insertCells(1, cells);
  applyProposal(model, focus);
  assert.deepEqual(model.cells.map(c => c.getSource()), ['a = 1', 'x = 4', 'x * 2', 'b = 2', 'a + b']);
  assert.ok(model.cells.every(c => c.execution_count === null));
  assert.throws(() => applyProposal(model, focus), /changed/);
  assert.ok((await post({ type: 'review', requestId, decision: 'apply', proposalId: focus.proposal.id })).ok);
  assert.equal((await poll()).focus, undefined);
  assert.throws(() => server.drafts.propose(requestId, [code('late')]), /expired/);
  assert.equal(await readFile(join(directory, source), 'utf8'), text);
  assert.doesNotMatch((await (await fetch(server.url + 'logs')).json()).logs, /walkthrough|Explain multiplication|console\.log/);
  assert.ok((await post({ type: 'leave', path: initial.path })).ok);
  assert.ok((await post({ type: 'start', mode: 'example', name: 'Example' })).ok);
  const example = JSON.parse(await readFile(join(directory, 'Example.ipynb'), 'utf8'));
  assert.equal(example.cells.filter(c => c.execution_count === null).length, 3);
});

test('invalid split sources fail without creating a notebook', async t => {
  const dir = await temp(t);
  for (const content of [' ', 'a\0b', Buffer.from([0xff]), 'x'.repeat(50001)]) {
    await writeFile(join(dir, 'source'), content);
    await assert.rejects(openDocument(dir, { mode: 'split', name: 'Test', source: 'source' }, new Drafts()), /UTF-8/);
    await assert.rejects(readFile(join(dir, 'Test.ipynb')), { code: 'ENOENT' });
  }
});

test('cell edits retain identity and protect concurrent changes, stale requests and existing outputs', async t => {
  const model = notebook(t);
  const cell = model.cells[1];
  cell.setOutputs([{ output_type: 'stream', name: 'stdout', text: '2' }]);
  cell.execution_count = 3;
  const drafts = new Drafts();
  const share = () => drafts.share({ cellId: cell.id, kind: 'code', source: cell.getSource() }, () => {});
  await share();
  const { requestId } = drafts.focus;
  assert.throws(() => drafts.propose(requestId, [code('a'), code('b')]), /one replacement/);
  drafts.propose(requestId, [code('b = 4')]);
  assert.throws(() => drafts.propose(requestId, [code('b = 3')]), /waiting/);
  cell.setSource('b = 5');
  assert.throws(() => applyProposal(model, drafts.focus), /changed/);
  assert.equal(cell.execution_count, 3);
  drafts.review({ requestId, proposalId: drafts.focus.proposal.id, decision: 'dismiss' });
  await share();
  assert.throws(() => drafts.propose(requestId, [code('late')]), /expired/);
  const id = drafts.focus.requestId;
  drafts.propose(id, [code('b = 6')]);
  applyProposal(model, drafts.focus);
  drafts.review({ requestId: id, proposalId: drafts.focus.proposal.id, decision: 'apply' });
  assert.equal(model.cells[1], cell);
  assert.equal(cell.execution_count, null);
  assert.deepEqual(cell.getOutputs(), []);
  drafts.propose(id, [code('b = 7')]);
  applyProposal(model, drafts.focus);
  assert.deepEqual(model.cells.map(c => c.getSource()), ['a = 1', 'b = 7', 'a + b']);
});

function content(model) {
  return {
    model: { sharedModel: model, cells: {} }, widgets: model.cells.map(sharedModel => ({ model: { sharedModel } })),
    deselectAll() {}, get activeCell() { return this.widgets[this.activeCellIndex]; },
  };
}

test('selected steps run in order, skip unchecked cells, stop on errors and protect edited steps', async t => {
  const model = notebook(t);
  const book = content(model);
  const calls = [];
  const commands = { execute: async name => {
    assert.equal(name, 'notebook:run-cell');
    calls.push(book.activeCellIndex);
    return true;
  } };
  const [a, b, c] = model.cells.map(cell => cell.id);
  await runSteps(book, commands, new Set([c, a]));
  assert.deepEqual(calls, [0, 2]);
  let runs = 0;
  await runSteps(book, { execute() { runs++; return false; } }, new Set([a, b]));
  assert.equal(runs, 1);
  await assert.rejects(runSteps(book, { execute() { model.cells[1].setSource('new'); return true; } },
    new Set([a, b])), /changed/);
});

test('blank notebook splits a picked file in place only after sharing and reviewing', async t => {
  const { window } = new JSDOM('<body></body>');
  globalThis.document = window.document;
  globalThis.window = window;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.remove(); };
  let ui;
  t.after(() => { ui?.dispose(); window.close(); delete globalThis.document; delete globalThis.window; delete globalThis.ResizeObserver; });
  const model = YNotebook.create();
  t.after(() => model.dispose());
  const drafts = new Drafts();
  drafts.append([code('')]);
  model.insertCells(0, drafts.pending);
  const book = content(model);
  book.widgets[0].node = document.createElement('article');
  const requests = [];
  const api = async (_, action) => {
    requests.push(action.type);
    if (action.type === 'ask') await drafts.share(action, async data => {
      assert.equal(JSON.parse(data).source, 'x = 2\nprint(x)');
    });
    else {
      drafts.review(action);
      if (action.decision === 'apply') {
        book.widgets = content(model).widgets;
        for (const widget of book.widgets) widget.node = document.createElement('article');
      }
    }
  };
  const panel = { content: book, context: { path: 'Untitled.ipynb', model: {} }, sessionContext: {}, toolbar: {} };
  ui = mountWorkspace(panel, { shell: {}, commands: { execute() { assert.fail('Unexpected run'); } } }, api,
    (cell, split, options) => showShare(cell, split, api, options));
  const poll = () => ui.sync({ canAsk: true, focus: structuredClone(drafts.focus) });
  const find = selector => document.querySelector(selector);
  const click = label => [...document.querySelectorAll('button')].find(b => b.textContent === label).onclick();
  poll();
  assert.equal(find('.cj-split-guide').hidden, false);
  const input = find('.cj-split-guide input');
  const file = { name: 'demo.py', size: 14, arrayBuffer: async () => new TextEncoder().encode('x = 2\nprint(x)') };
  Object.defineProperty(input, 'files', { value: [file] });
  await input.onchange();
  assert.match(find('dialog h2').textContent, /demo.py/);
  assert.equal(find('dialog pre').textContent, 'x = 2\nprint(x)');
  await click('Cancel');
  assert.deepEqual(requests, []);
  assert.equal(model.cells[0].getSource(), '');
  await input.onchange();
  await click('Send to Copilot for splitting');
  poll();
  assert.match(find('.cj-focus').textContent, /Waiting for Copilot/);
  await click('Stop waiting');
  assert.equal(drafts.focus, undefined);
  await input.onchange();
  await click('Send to Copilot for splitting');
  drafts.propose(drafts.focus.requestId, [code('x = 2'), code('print(x)')]);
  poll();
  assert.match(find('.cj-focus').textContent, /2 code cells ready/);
  await click('Review steps');
  assert.equal(model.cells[0].getSource(), '');
  model.cells[0].setSource('my edit');
  await click('Insert steps');
  assert.match(find('dialog [role="status"]').textContent, /changed/);
  assert.equal(model.cells[0].getSource(), 'my edit');
  await click('Review later');
  model.cells[0].setSource('');
  await click('Review steps');
  await click('Insert steps');
  assert.deepEqual(requests, ['ask', 'review', 'ask', 'review']);
  assert.equal(find('dialog [role="status"]')?.textContent, undefined);
  assert.deepEqual(model.cells.map(c => c.getSource()), ['x = 2', 'print(x)']);
  assert.ok(model.cells.every(c => c.execution_count === null));
  assert.match(find('.cj-note').textContent, /Run on cell 1/);
});

test('save retries, current file navigation and script preview have separate effects', async t => {
  const { window } = new JSDOM('<body></body>');
  globalThis.document = window.document;
  globalThis.window = window;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () {
    this.dispatchEvent(new window.Event('close'));
    this.remove();
  };
  let ui;
  t.after(() => { ui?.dispose(); window.close(); delete globalThis.document; delete globalThis.window; delete globalThis.ResizeObserver; });
  const model = notebook(t);
  const book = content(model);
  for (const widget of book.widgets) widget.node = document.createElement('article');
  const actions = [];
  const api = async (_, action) => {
    actions.push(action);
    return { name: 'Demo.py', before: 'a = 0', after: 'a = 1', line: 1, token: 'preview' };
  };
  let saves = 0;
  const context = { path: 'Demo.ipynb', model: { dirty: true }, async save() {
    if (!saves++) throw new Error('Failed');
    context.model.dirty = false;
  } };
  ui = mountWorkspace({ content: book, context, sessionContext: {}, toolbar: {} }, { shell: {} }, api);
  const find = selector => document.querySelector(selector);
  const click = label => [...document.querySelectorAll('button')].find(b => b.textContent === label).onclick();
  assert.equal([...document.querySelectorAll('button')].find(b => b.textContent === 'Review script…').hidden, true);
  ui.sync({ workingFolder: 'reports', sourceLink: { name: 'Demo.py', groups: model.cells.map(c => [c.id]) } });
  assert.equal(find('.cj-title strong').textContent, 'reports/Demo.ipynb');
  const files = find('#cj-project');
  await files.switchNotebook({ mode: 'open', folder: 'reports', name: 'Demo.ipynb' });
  assert.equal(files.hidden, true);
  const pending = files.switchNotebook({ mode: 'open', folder: 'other', name: 'Demo.ipynb' });
  assert.deepEqual([...document.querySelectorAll('dialog pre')].map(n => n.textContent), ['reports/Demo.ipynb', 'other/Demo.ipynb']);
  await click('Cancel');
  await pending;
  assert.equal(saves, 0);
  await click('Save notebook');
  assert.match(find('.cj-title span').textContent, /Save failed/);
  await click('Retry save');
  assert.match(find('.cj-note').textContent, /Saved reports\/Demo.ipynb.*Demo.py unchanged/);
  assert.equal(saves, 2);
  assert.deepEqual(actions, []);
  await click('Review script…');
  await find('.cj-regions button').onclick();
  assert.equal(actions.length, 1);
  assert.equal(actions[0].type, 'sourcePreview');
  assert.equal(actions[0].parts[0].id, model.cells[0].id);
  assert.match(find('dialog .cj-diff').textContent, /a = 0/);
  await click('Apply to source file');
  assert.deepEqual(actions[1], { type: 'sourceApply', token: 'preview' });
});

test('cell view wires Play, checkboxes, Classic Jupyter and consent to the clicked cell', async t => {
  const dom = new JSDOM('<body></body>');
  const { window } = dom;
  globalThis.document = window.document;
  globalThis.window = window;
  globalThis.ResizeObserver = class { observe() {} disconnect() {} };
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.remove(); };
  let ui;
  t.after(() => { ui?.dispose(); window.close(); delete globalThis.document; delete globalThis.window; delete globalThis.ResizeObserver; });
  const model = notebook(t);
  const book = content(model);
  for (const w of book.widgets) {
    w.node = document.createElement('article');
    document.body.append(w.node);
  }
  const ran = [], sent = [];
  const app = { shell: {}, commands: { execute: async () => { ran.push(book.activeCellIndex); return true; } } };
  const api = async (_, action) => sent.push(action);
  const panel = { content: book, context: { path: 'Demo.ipynb', model: {} }, sessionContext: {}, toolbar: {} };
  ui = mountWorkspace(panel, app, api, (cell, split, options) => showShare(cell, split, api, options));
  ui.sync({ canAsk: true });
  const rows = document.querySelectorAll('.cj-cellbar');
  assert.equal(rows.length, 3);
  const batch = document.querySelector('.cj-batch');
  assert.equal(batch.hidden, true);
  assert.match(rows[1].querySelector('.cj-play').textContent, /Run/);
  rows[1].querySelector('.cj-play').click();
  await new Promise(resolve => setImmediate(resolve));
  rows[2].querySelector('input').click();
  rows[0].querySelector('input').click();
  assert.equal(batch.hidden, false);
  assert.equal(batch.querySelector('.cj-summary').textContent, 'Cells 1, 3 checked');
  assert.equal(batch.querySelector('.cj-primary').textContent, 'Run 2 code cells');
  document.querySelector('.cj-tools .cj-primary').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(ran, [1, 0, 2]);
  rows[1].querySelector('.cj-talk').click();
  assert.match(document.querySelector('dialog h2').textContent, /Cell 2/);
  assert.equal(document.querySelector('dialog pre').textContent, 'b = 2');
  assert.equal(sent.length, 0);
  document.querySelector('dialog textarea').value = 'Improve this';
  await document.querySelector('dialog .cj-primary').onclick();
  assert.equal(sent[0].cellId, model.cells[1].id);
  assert.equal(sent[0].instruction, 'Improve this');
  const click = async label => {
    const control = [...document.querySelectorAll('button')].find(button => button.textContent === label);
    assert.ok(control, 'Missing ' + label);
    await control.onclick();
  };
  await click('Talk about selection');
  await click('Reorganize');
  assert.doesNotMatch(document.querySelector('dialog pre').textContent, /b = 2/);
  await click('Send to chat');
  assert.equal(sent[1].purpose, 'reorganize');
  assert.deepEqual(sent[1].selection.map(s => s.source), ['a = 1', 'a + b']);
  await click('Uncheck all');
  assert.equal(batch.hidden, true);
  assert.equal(document.querySelectorAll('.cj-cellbar input:checked').length, 0);
  rows[0].querySelector('.cj-more').click();
  await click('Split with AI…');
  assert.equal(document.querySelector('dialog select').options.length, 5);
  document.querySelector('dialog select').value = 'Debug';
  await click('Send to Copilot for splitting');
  assert.match(sent[2].instruction, /assertions/);
  model.cells[1].setSource('b = 4');
  rows[1].querySelector('.cj-more').click();
  await click('Cell history');
  await click('Restore this version');
  assert.equal(model.cells[1].getSource(), 'b = 2');
  model.cells[1].setOutputs([{ output_type: 'error', ename: 'Example', evalue: 'error', traceback: ['example failure'] }]);
  rows[1].querySelector('.cj-more').click();
  await click('Fix error');
  assert.match(document.querySelector('dialog pre').textContent, /example failure/);
  document.querySelector('dialog h3 + label input').click();
  assert.doesNotMatch(document.querySelector('dialog pre').textContent, /example failure/);
  await click('Send to chat');
  assert.equal(sent[3].output, '');
  ui.sync({ canAsk: true, focus: { requestId: 'one', cellId: model.cells[1].id,
    kind: 'code', source: 'b = 2', proposal: { id: 'edit', cells: [{ cell_type: 'code', source: 'b = 3' }] } } });
  assert.equal(rows[0].querySelector('.cj-talk').disabled, true);
  await click('Review changes');
  await click('Review later');
  assert.equal(model.cells[1].getSource(), 'b = 2');
  ui.sync({ canAsk: true });
  rows[1].querySelector('.cj-more').click();
  await click('Delete cell…');
  assert.equal(document.querySelector('dialog pre').textContent, 'b = 2');
  await click('Cancel');
  assert.equal(model.cells.length, 3);
  rows[1].querySelector('.cj-talk').click();
  model.cells[1].setSource('b = 5');
  await click('Send to chat');
  assert.match(document.querySelector('dialog [role="alert"]').textContent, /changed/);
  assert.equal(sent.length, 4);
  await click('Cancel');
  model.cells[1].setSource('b = 2');
  rows[1].querySelector('.cj-more').click();
  await click('Clear output');
  assert.deepEqual(model.cells[1].getOutputs(), []);
  assert.equal(model.cells[1].getSource(), 'b = 2');
  await click('Inspect');
  assert.equal(document.querySelector('[aria-controls="cj-inspector"]').getAttribute('aria-expanded'), 'true');
  await click('Timeline');
  assert.match(document.getElementById('cj-inspector').textContent, /Skipped/);
  await click('Inspect');
  document.querySelector('.cj-identity button:last-child').click();
  assert.ok(!document.body.classList.contains('cj-cards'));
  assert.equal(ran.length, 3);
});
