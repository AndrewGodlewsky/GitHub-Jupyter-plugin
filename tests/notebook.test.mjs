import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Drafts, listFolder, openDocument, suggestedName } from '../src/notebook.mjs';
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
  assert.deepEqual((await listFolder(dir)).files.map(item => item.name), ['Budget (1).ipynb', 'Budget.ipynb']);
});

test('browse one level at a time and start in the selected folder without following links', async t => {
  const directory = await folder(t);
  const nested = join(directory, 'Data #1', 'reports');
  await mkdir(nested, { recursive: true });
  await writeFile(join(directory, '.env'), 'private');
  await writeFile(join(nested, 'Plot.ipynb'), '{}');
  await symlink(nested, join(directory, 'shortcut'), 'junction');
  const launched = [];
  const server = await startServer({ directory, launch: async options => {
    launched.push(options.directory);
    return { close() {} };
  } });
  t.after(() => server.close());
  const post = folder => fetch(server.url + 'command', { method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
    body: JSON.stringify({ type: 'start', mode: 'open', name: 'Plot.ipynb', folder }) });
  const state = async path => fetch(server.url + 'state?folder=' + encodeURIComponent(path));
  const root = await (await state('')).json();
  assert.equal(root.files[0].kind, 'folder');
  assert.deepEqual(Object.fromEntries(root.files.map(f => [f.name, f.kind])),
    { 'Data #1': 'folder', '.env': 'file', shortcut: 'link' });
  for (const path of ['..', 'Data #1/../', '/tmp', 'x\\y', 'C:/Windows', 'shortcut', '.env']) {
    assert.equal((await state(path)).status, 400);
    assert.equal((await post(path)).status, 400);
  }
  const path = 'Data #1/reports';
  const listing = await (await state(path)).json();
  assert.equal(listing.folder, path);
  assert.deepEqual(listing.files, [{ name: 'Plot.ipynb', kind: 'notebook' }]);
  assert.deepEqual(launched, []);
  assert.match((await (await post(path)).json()).path, /\/notebooks\/Plot.ipynb$/);
  assert.equal((await (await state(path)).json()).active, 'Plot.ipynb');
  assert.equal((await (await fetch(server.url + 'drafts')).json()).workingFolder, path);
  assert.deepEqual(launched, [await realpath(nested)]);
});

test('scripts become unexecuted cells before drafts and originals are preserved', async t => {
  const dir = await folder(t);
  const queue = new Drafts();
  queue.append([code('x + 1')]);
  const source = 'Analysis.py';
  const script = '# %% section\r\nx = 1\r\n#%%\r\nprint(x)';
  await writeFile(join(dir, source), script);
  await writeFile(join(dir, 'Analysis.ipynb'), 'existing');
  const created = await openDocument(dir, { mode: 'file', source, name: 'Analysis' }, queue);
  assert.equal(created, 'Analysis (1).ipynb');
  const { cells } = JSON.parse(await readFile(join(dir, created), 'utf8'));
  assert.deepEqual(cells.map(c => c.source), ['x = 1\n', 'print(x)', 'x + 1']);
  assert.ok(cells.every(c => c.execution_count === null && !c.outputs.length));
  assert.deepEqual(queue.pending, []);
  assert.equal(await readFile(join(dir, source), 'utf8'), script);
  assert.equal(await readFile(join(dir, 'Analysis.ipynb'), 'utf8'), 'existing');
});

test('starter cells reference local filenames without embedding data', async t => {
  const dir = await folder(t);
  const from = source => openDocument(dir, { mode: 'file', source, name: 'preview' }, new Drafts());
  for (const [source, pattern] of [["Sam's.csv", /read_csv\(file, nrows=100\)/], ['data.tsv', /sep="\\t"/],
    ['example.json', /stream.read\(2000\)/], ['image.bin', /file.stat\(\)/]]) {
    await writeFile(join(dir, source), 'private');
    const { cells } = JSON.parse(await readFile(join(dir, await from(source)), 'utf8'));
    assert.ok(cells[0].source.includes('Path(' + JSON.stringify(source) + ')'));
    assert.match(cells[0].source, pattern);
    assert.doesNotMatch(cells[0].source, /private/);
  }
  for (const source of ['../escape.py', '..\\escape.py', 'C:bad', '.', 'missing.py']) await assert.rejects(from(source));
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
  const duplicate = await openDocument(dir, { mode: 'duplicate', name, source: name, document: {} }, queue);
  assert.equal(duplicate, 'Sample (2).ipynb');
  assert.deepEqual(JSON.parse(await readFile(join(dir, duplicate), 'utf8')), document);
  assert.equal(await readFile(join(dir, name), 'utf8'), JSON.stringify(document));
  for (const source of ['../Sample.ipynb', 'data.csv', '.hidden.ipynb']) {
    await assert.rejects(openDocument(dir, { mode: 'duplicate', name: 'bad', source }, queue));
  }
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
  assert.deepEqual((await listFolder(dir)).files, []);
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
  assert.deepEqual((await listFolder(directory)).files, []);
  const action = { type: 'start', mode: 'new', name: 'Demo' };
  const [a, b] = await Promise.all([post(action), post(action)]);
  assert.equal((await a.json()).path, (await b.json()).path);
  assert.equal(launches, 1);
  assert.deepEqual(sent, []);
  assert.ok((await post({ type: 'ask', source: 'x', output: 'x'.repeat(5000) })).ok);
  assert.deepEqual(sent, [{ source: 'x', output: 'x'.repeat(4000) }]);
});
