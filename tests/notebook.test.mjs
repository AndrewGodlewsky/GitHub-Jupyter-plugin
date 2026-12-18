import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Drafts, notebooks, openDocument, suggestedName } from '../src/notebook.mjs';
import { startServer } from '../src/server.mjs';

const code = source => ({ kind: 'code', source });
async function folder(t) {
  const directory = await mkdtemp(join(tmpdir(), 'notebook-docs-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test('drafts are atomic, bounded, normalized and cannot supply outputs or trusted metadata', () => {
  const drafts = new Drafts();
  assert.throws(() => drafts.append([code('x'), { kind: 'shell', source: 'echo' }]));
  assert.throws(() => drafts.append([code('a'.repeat(50001))]));
  assert.throws(() => drafts.append(Array(201).fill(code('x'))));
  assert.equal(drafts.pending.length, 0);
  const [id] = drafts.append([{ ...code('x\r\n'), metadata: { trusted: true }, outputs: [{}] }]);
  assert.deepEqual(drafts.pending[0], { id, source: 'x\n', cell_type: 'code', metadata: {}, outputs: [], execution_count: null });
  drafts.append([code('next')]);
  drafts.acknowledge([id]);
  assert.deepEqual(drafts.pending.map(c => c.source), ['next']);
});

test('new files include initial drafts and never overwrite a previous notebook', async t => {
  const dir = await folder(t);
  const queue = new Drafts();
  const action = { mode: 'new', name: 'Budget' };
  queue.append([code('x = 8')]);
  assert.equal(await openDocument(dir, action, queue), 'Budget.ipynb');
  assert.equal(queue.pending.length, 0);
  assert.equal(await openDocument(dir, action, queue), 'Budget (1).ipynb');
  const content = JSON.parse(await readFile(join(dir, 'Budget.ipynb'), 'utf8'));
  assert.equal(content.cells[0].source, 'x = 8');
  assert.deepEqual(await notebooks(dir), ['Budget (1).ipynb', 'Budget.ipynb']);
});

test('open does not change existing content, import copies all outputs and metadata', async t => {
  const dir = await folder(t);
  const queue = new Drafts();
  queue.append([code('later')]);
  const document = { nbformat: 4, nbformat_minor: 5, metadata: { example: true },
    cells: [{ cell_type: 'code', source: ['x=1\n', 'x'], metadata: {},
      outputs: [{ output_type: 'display_data', data: { 'text/html': '<table></table>' } }], execution_count: 9 }] };
  const name = 'Sample.ipynb';
  await writeFile(join(dir, name), JSON.stringify(document));
  await openDocument(dir, { mode: 'open', name }, queue);
  assert.equal(await readFile(join(dir, name), 'utf8'), JSON.stringify(document));
  const copy = await openDocument(dir, { mode: 'copy', name, document }, queue);
  assert.notEqual(copy, name);
  assert.deepEqual(JSON.parse(await readFile(join(dir, copy), 'utf8')), document);
  assert.equal(queue.pending.length, 1);
});

test('rejects path traversal, device filenames, invalid imports and hidden files', async t => {
  const dir = await folder(t);
  const queue = new Drafts();
  for (const name of ['../bad', 'a\\b', 'c:/file', '.hidden', 'CON.ipynb']) {
    await assert.rejects(openDocument(dir, { mode: 'new', name }, queue));
  }
  await assert.rejects(openDocument(dir, { mode: 'copy', name: 'test', document: {} }, queue));
  assert.equal(suggestedName('Test / Example.ipynb'), 'Test - Example');
  assert.deepEqual(await notebooks(dir), []);
});

test('only explicit launch starts Jupyter, even for concurrent requests, and sharing requires an explicit command', async t => {
  const directory = await folder(t);
  const sent = [];
  let launches = 0;
  const server = await startServer({ directory, send: data => sent.push(JSON.parse(data)),
    launch: async () => { launches++; return { close() {} }; } });
  t.after(() => server.close());
  const post = data => fetch(server.url + 'command', { method: 'POST', body: JSON.stringify(data),
    headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' } });
  server.drafts.append([code('x')]);
  await fetch(server.url + 'state');
  assert.equal((await post({ type: 'run' })).status, 400);
  assert.equal(launches, 0);
  assert.deepEqual(await notebooks(directory), []);
  const action = { type: 'start', mode: 'new', name: 'Demo' };
  const [a, b] = await Promise.all([post(action), post(action)]);
  assert.equal((await a.json()).path, (await b.json()).path);
  assert.equal(launches, 1);
  assert.deepEqual(sent, []);
  assert.ok((await post({ type: 'ask', source: 'x', output: 'x'.repeat(5000) })).ok);
  assert.deepEqual(sent, [{ source: 'x', output: 'x'.repeat(4000) }]);
});
