import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, readFile, realpath, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { YNotebook } from '@jupyter/ydoc';
import { createTracker, prerequisites } from '../panel/inspect.mjs';
import { languageOf, diffLines } from '../panel/tools.mjs';
import { applyProposal, runSteps } from '../panel/workspace.mjs';
import { openDocument, Drafts } from '../src/notebook.mjs';
import { projectPython } from '../src/kernel.mjs';
import { startServer } from '../src/server.mjs';
import { chatPrompt } from '../src/canvas.mjs';

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'cj-dev-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  // Match resolveFolder in the launcher. macOS aliases /var to /private/var.
  return realpath(dir);
}
const code = source => ({ kind: 'code', source });
function fixture(t) {
  const drafts = new Drafts();
  drafts.append([code('x = 1'), code('y = 2'), code('x + y')]);
  const model = YNotebook.create();
  model.insertCells(0, drafts.pending);
  t.after(() => model.dispose());
  return { drafts, model };
}
const target = cell => ({ cellId: cell.id, kind: cell.cell_type, source: cell.getSource(), output: '' });

test('source sync previews exact marker ranges, protects adjacent source and rejects drift and replay', async t => {
  const dir = await folder(t);
  const file = join(dir, 'original.py');
  const original = '\uFEFF# %% x = 1\r\nx = 1\r\n# %% output\r\nprint(x)\r\n';
  await writeFile(file, original);
  let link;
  await openDocument(dir, { name: 'demo', mode: 'file', source: 'original.py' }, new Drafts(), value => { link = value; });
  const [[first], [second]] = link.info.groups;
  const change = await link.preview([{ id: first, source: 'x = 1234' }]);
  assert.equal(change.line, 2);
  assert.equal(await readFile(file, 'utf8'), original);
  assert.deepEqual(diffLines(change.before, change.after, change.line), ['@@ line 2 @@', '- x = 1', '+ x = 1234', '  ']);
  await assert.rejects(link.apply('wrong'), /Preview/);
  await link.apply(change.token);
  assert.equal(await readFile(file, 'utf8'), original.replace('\nx = 1', '\nx = 1234'));
  await assert.rejects(link.apply(change.token), /Preview/);
  const later = await link.preview([{ id: second, source: 'print(x + 1)' }]);
  assert.equal(later.before, 'print(x)\n');
  await writeFile(file, 'external change');
  await assert.rejects(link.apply(later.token), /changed/);
  assert.equal(await readFile(file, 'utf8'), 'external change');
});

test('source linking survives a reviewed split and never trusts imported paths', async t => {
  const directory = await folder(t);
  await writeFile(join(directory, 'example.py'), 'x = 1\nprint(x)');
  const server = await startServer({ directory, send: async () => {}, launch: async () => ({ close() {} }) });
  t.after(() => server.close());
  const post = async action => {
    const res = await fetch(server.url + 'command', { method: 'POST', body: JSON.stringify(action),
      headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' } });
    return res.json();
  };
  const poll = async () => (await fetch(server.url + 'drafts')).json();
  await post({ type: 'start', mode: 'split', name: 'Steps', source: 'example.py' });
  const { splitId, path } = await poll();
  await post({ type: 'ask', cellId: splitId, source: 'x = 1\nprint(x)', kind: 'raw', split: true, output: '' });
  const { requestId } = (await poll()).focus;
  server.drafts.propose(requestId, [code('x = 2'), code('print(x)')]);
  const { proposal } = (await poll()).focus;
  await post({ type: 'review', requestId, decision: 'apply', proposalId: proposal.id });
  const { sourceLink } = await poll();
  assert.deepEqual(sourceLink.groups[0], proposal.cells.map(c => c.id));
  const preview = await post({ type: 'sourcePreview', parts: proposal.cells, path: '../ignored.py' });
  assert.equal(preview.name, 'example.py');
  await post({ type: 'sourceApply', token: preview.token });
  assert.equal(await readFile(join(directory, 'example.py'), 'utf8'), 'x = 2\n\nprint(x)');
  await post({ type: 'leave', path });
  await post({ type: 'start', mode: 'open', name: 'Steps.ipynb' });
  assert.equal((await poll()).sourceLink, undefined);
  assert.ok((await post({ type: 'sourceApply', token: preview.token })).error);
});

test('language markers select their runtimes and .venv choice stays explicit', async t => {
  const dir = await folder(t);
  assert.equal(await projectPython(dir), undefined);
  const exe = process.platform === 'win32' ? 'Scripts/python.exe' : 'bin/python';
  await mkdir(join(dir, '.venv', exe.split('/')[0]), { recursive: true });
  await writeFile(join(dir, '.venv', 'pyvenv.cfg'), '');
  await writeFile(join(dir, '.venv', exe), '');
  assert.equal(await projectPython(dir), join(dir, '.venv', exe));
  for (const [ext, expected] of Object.entries({ js: 'JavaScript', ts: 'TypeScript', ps1: 'PowerShell', sql: 'SQL' })) {
    const source = 'source.' + ext;
    await writeFile(join(dir, source), 'sample');
    const name = await openDocument(dir, { mode: 'file', name: ext, source }, new Drafts());
    const { cells } = JSON.parse(await readFile(join(dir, name), 'utf8'));
    assert.equal(languageOf(cells[0].source), expected);
    assert.equal(cells[0].execution_count, null);
  }
});

test('timeline records success, failure and skipped steps, with stale flags, history and output snapshots', async t => {
  const { model } = fixture(t);
  const [first, second, third] = model.cells;
  const book = { model: { sharedModel: model }, deselectAll() {},
    get activeCell() { return { model: { sharedModel: model.cells[this.activeCellIndex] } }; } };
  const tracker = createTracker(model, () => {});
  const run = async () => runSteps(book, { execute: () => book.activeCellIndex !== 1 },
    new Set(model.cells.map(c => c.id)), undefined, tracker);
  await run();
  assert.deepEqual(tracker.timeline.map(e => e.status), ['Skipped', 'Failed', 'Completed']);
  assert.ok(tracker.state(first).duration >= 0);
  assert.ok(tracker.state(second).failed);
  assert.equal(tracker.state(third).ran, undefined);
  tracker.edit('AI proposal', () => first.setSource('x = 5'));
  assert.equal(tracker.versions.at(-1).source, 'x = 1');
  assert.ok(tracker.state(first).stale && tracker.state(second).stale);
  first.setOutputs([{ output_type: 'stream', name: 'stdout', text: '5' }]);
  await run();
  assert.equal(tracker.state(first).stale, false);
  assert.deepEqual(tracker.outputs.filter(item => item.id === first.id).map(item => item.text), ['', '5']);
  tracker.reset();
  assert.ok(tracker.state(first).stale);
  tracker.dispose();
  assert.deepEqual(prerequisites([[], [], [0], [0, 2], [], [3]], 5), [0, 2, 3, 5]);
});

test('selected AI context omits unchecked cells and guards the whole selection against stale changes', async t => {
  const { drafts, model } = fixture(t);
  const [a, b, c] = model.cells;
  const selection = [a, c].map(target);
  let prompt;
  await drafts.share({ ...selection[0], selection, purpose: 'combine' }, (data, focus) => { prompt = chatPrompt('one', data, focus); });
  assert.match(prompt, /Combine/);
  assert.doesNotMatch(prompt, /y = 2/);
  drafts.propose(drafts.focus.requestId, [code('x = 1\nx + y')]);
  c.setSource('changed');
  assert.throws(() => applyProposal(model, drafts.focus), /changed/);
  c.setSource('x + y');
  applyProposal(model, drafts.focus);
  assert.equal(model.cells.length, 2);
  assert.equal(model.cells[1], b);
  assert.equal(model.cells[0].execution_count, null);
});

test('test proposals insert below the reviewed step, discussion cannot edit', async t => {
  const { drafts, model } = fixture(t);
  const [cell] = model.cells;
  await drafts.share({ ...target(cell), purpose: 'discuss' }, () => {});
  assert.throws(() => drafts.propose(drafts.focus.requestId, [code('change')]), /chat/);
  await drafts.share({ ...target(cell), purpose: 'tests' }, () => {});
  drafts.propose(drafts.focus.requestId, [code('assert x == 1')]);
  applyProposal(model, drafts.focus);
  assert.equal(model.cells[0], cell);
  assert.equal(model.cells[1].getSource(), 'assert x == 1');
  assert.equal(model.cells[1].execution_count, null);
});
