import test from 'node:test';
import assert from 'node:assert/strict';
import { Notebook, exportNotebook } from '../src/notebook.mjs';

const code = source => ({ kind: 'code', source });
const run = (...cells) => ({ type: 'run', cells: cells.map(({ id, source }) => ({ id, source })) });
function fixture() {
  const executed = [];
  const book = new Notebook({ create: () => ({
    async run(source, emit) {
      executed.push(source);
      emit({ ready: true });
      emit({ output: { output_type: 'stream', name: 'stdout', text: 'first' } });
      emit({ clear: true, wait: true });
      for (const text of ['a', 'b']) emit({ output: { output_type: 'stream', name: 'stdout', text } });
      return { count: executed.length, failed: source === 'fail' };
    },
    close() {},
  }) });
  return { book, executed };
}

test('append is atomic, inert and validates kind and size', () => {
  const { book, executed } = fixture();
  assert.throws(() => book.append([code('x'), { kind: 'shell', source: 'echo' }]));
  assert.throws(() => book.append([code('a'.repeat(50001))]));
  assert.throws(() => book.append(Array(201).fill(code('x'))));
  assert.equal(book.cells.length, 0);
  book.append([code('ok')]);
  assert.deepEqual(executed, []);
  assert.equal(book.cells[0].author, 'Copilot');
});

test('run uses reviewed sources in notebook order, skips unchecked and stops on exception', async () => {
  const { book, executed } = fixture();
  book.append(['a', 'skip', 'fail', 'last'].map(code));
  const [a, skip, fail, last] = book.cells;
  await book.command(run(last, fail, a));
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(executed, ['a', 'fail']);
  assert.equal(skip.count, null);
  assert.equal(last.state, 'draft');
  assert.equal(fail.state, 'error');
  assert.equal(a.outputs[0].text, 'ab');
  assert.equal(book.status, 'Idle');
  await book.command({ type: 'restart' });
  assert.equal(a.state, 'previous');
  assert.equal(book.status, 'Offline');
});

test('rejects stale or duplicate run requests, Markdown execution and concurrent edits', async () => {
  const { book, executed } = fixture();
  book.append([code('x'), { kind: 'markdown', source: 'note' }]);
  const [cell, note] = book.cells;
  const stale = run(cell);
  const edit = { type: 'edit', id: cell.id, previous: 'x', source: 'y' };
  await book.command(edit);
  await assert.rejects(book.command(edit), /elsewhere/);
  for (const bad of [stale, run(cell, cell), run(note), run()]) await assert.rejects(book.command(bad));
  assert.deepEqual(executed, []);
});

test('import discards executable metadata, outputs and counts, export uses Python nbformat 4.5', async () => {
  const { book } = fixture();
  const document = { nbformat: 4, cells: [{ cell_type: 'code', source: ['x=1\n', 'x'],
    outputs: [{ data: { 'text/html': '<script>' } }], execution_count: 9 }] };
  const action = { type: 'import', name: 'Sample', revision: 0, document };
  await book.command(action);
  assert.equal(book.cells[0].source, 'x=1\nx');
  assert.equal(book.cells[0].author, 'Imported');
  const file = exportNotebook(book);
  assert.equal(file.nbformat_minor, 5);
  assert.deepEqual(file.cells[0].outputs, []);
  assert.equal(file.cells[0].execution_count, null);
  await assert.rejects(book.command(action), /changed/);
  document.metadata = { kernelspec: { language: 'R' } };
  await assert.rejects(book.command({ ...action, revision: book.revision }), /Python/);
  assert.equal(book.name, 'Sample');
});

test('interruption during startup discards pending code, reset ignores late callbacks', async () => {
  let emit, finish;
  const book = new Notebook({ create: () => ({
    run(_, callback) { emit = callback; return new Promise(resolve => { finish = resolve; }); },
    close() {},
  }) });
  book.append([code('pending')]);
  const action = run(book.cells[0]);
  await book.command(action);
  await assert.rejects(book.command(action), /progress/);
  await book.command({ type: 'interrupt' });
  emit({ output: { text: 'late' } });
  finish({ count: 1 });
  await Promise.resolve();
  assert.equal(book.cells[0].state, 'stopped');
  assert.deepEqual(book.cells[0].outputs, []);
});

test('only explicit ask shares source and bounded text, never images', async () => {
  const messages = [];
  const book = new Notebook({ send: data => messages.push(JSON.parse(data)) });
  const [id] = book.append([code('result')]);
  book.cells[0].outputs = [{ data: { 'image/png': 'private', 'text/plain': 'x'.repeat(5000) } }];
  assert.deepEqual(messages, []);
  await book.command({ type: 'ask', id });
  assert.deepEqual(messages, [{ source: 'result', output: 'x'.repeat(4000) }]);
});
