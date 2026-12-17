import { JSDOM } from 'jsdom';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { startServer } from '../src/server.mjs';

test('panel keeps drafts while Copilot appends, confirms execution and renders selected outputs as inert text', async t => {
  const runs = [];
  const server = await startServer({ directory: process.cwd(), create: () => ({
    async run(source, emit) {
      runs.push(source);
      emit({ ready: true });
      emit({ output: { output_type: 'stream', name: 'stdout', text: '<script>hello</script>' } });
      return { count: runs.length, failed: false };
    },
    close() {},
  }) });
  t.after(() => server.close());
  const { url, book } = server;
  const dom = new JSDOM(await (await fetch(url)).text(), { url, runScripts: 'outside-only' });
  const { window } = dom;
  t.after(() => window.close());
  const $ = selector => window.document.querySelector(selector);
  window.fetch = (path, options) => fetch(new URL(path, url), options);
  let stream;
  window.EventSource = class { constructor() { stream = this; } };
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function (value) {
    this.returnValue = value;
    this.open = false;
    this.dispatchEvent(new window.Event('close'));
  };
  const idle = window.eval(await (await fetch(url + 'app.js')).text() + '\n;() => queue');
  await idle();
  assert.equal($('#welcome').hidden, false);
  $('#example').click();
  await idle();
  assert.equal(book.cells.length, 4);
  const first = $('article:nth-child(2) textarea');
  first.value = 'print(17)';
  first.dispatchEvent(new window.Event('input'));
  book.append([{ kind: 'markdown', source: '# <img src=x onerror=alert(1)>' }]);
  stream.onmessage({ data: book.revision });
  await idle();
  assert.equal(first.value, 'print(17)');
  assert.equal($('.prose img'), null);
  assert.ok($('article:last-child .prose').textContent.includes('<img'));
  $('article:nth-child(2) input').click();
  $('article:nth-child(4) input').click();
  $('#run').click();
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(runs, []);
  assert.ok($('dialog').open);
  $('dialog').close('yes');
  await idle();
  assert.deepEqual(runs, ['print(17)', book.cells[3].source]);
  assert.equal($('.outputs pre').textContent, '<script>hello</script>');
  assert.equal($('.outputs script'), null);
  assert.equal($('#notice').textContent, '');
});
