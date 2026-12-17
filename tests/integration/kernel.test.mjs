import assert from 'node:assert/strict';
import test from 'node:test';
import { startServer } from '../../src/server.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import { Kernel } from '../../src/kernel.mjs';

test('live notebook runs only the reviewed selection, streams a chart, exports and resets', { timeout: 180000 }, async t => {
  const server = await startServer({ directory: process.cwd() });
  t.after(() => server.close());
  const { book, url } = server;
  book.append([
    'import os\nprint(os.getcwd())\nvalues = [4, 9, 8]',
    'raise AssertionError("should be skipped")',
    'sum(values)',
    'import matplotlib.pyplot as plt\nplt.plot(values)\nplt.show()',
    '1 / 0',
    'print("should not run")',
  ].map(source => ({ kind: 'code', source })));
  const post = async action => {
    const response = await fetch(url + 'command', {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-notebook': '1' },
      body: JSON.stringify(action),
    });
    assert.ok(response.ok, await response.text());
    while (book.snapshot().busy) await delay(40);
  };
  const run = (...indices) => post({ type: 'run', cells: indices.map(i => {
    const { id, source } = book.cells[i];
    return { id, source };
  }) });
  await run(0, 2, 3, 4, 5);
  const file = await (await fetch(url + 'download')).json();
  const [setup, skipped, sum, plot, error, last] = file.cells;
  assert.equal(setup.outputs[0].text.trim(), process.cwd());
  assert.equal(skipped.execution_count, null);
  assert.equal(sum.outputs[0].data['text/plain'], '21');
  assert.match(plot.outputs.at(-1).data['image/png'], /^iVBOR/);
  assert.equal(error.outputs[0].ename, 'ZeroDivisionError');
  assert.equal(last.execution_count, null);
  await post({ type: 'restart' });
  await run(2);
  assert.equal(book.cells[2].outputs[0].ename, 'NameError');
});

test('live interrupt stops Python and the same kernel remains usable', { timeout: 120000 }, async t => {
  const kernel = new Kernel(process.cwd(), () => {});
  t.after(() => kernel.close());
  const outputs = [];
  const result = await kernel.run('import time\nprint("started", flush=True)\nfor _ in range(300): time.sleep(0.05)', event => {
    if (event.output) outputs.push(event.output);
    if (event.output?.text?.includes('started')) kernel.interrupt();
  });
  assert.equal(result.failed, true);
  assert.equal(outputs.at(-1).ename, 'KeyboardInterrupt');
  const next = await kernel.run('2 + 2', () => {});
  assert.equal(next.count, 2);
  assert.equal(next.failed, false);
});
