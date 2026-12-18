import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { WebSocket } from 'ws';
import { startServer } from '../../src/server.mjs';
import { Drafts, openDocument } from '../../src/notebook.mjs';

async function json(url, method = 'GET', data) {
  const response = await fetch(url, {
    method, headers: { 'content-type': 'application/json', 'x-notebook': '1', origin: new URL(url).origin },
    body: JSON.stringify(data),
  });
  assert.ok(response.ok, 'HTTP ' + response.status + ' during ' + method);
  return response.status === 204 ? null : response.json();
}

async function execute(ws, code, onOutput = () => {}) {
  const session = randomUUID();
  const header = { msg_type: 'execute_request', msg_id: randomUUID(), session, username: 'test',
    date: new Date().toISOString(), version: '5.3' };
  const messages = [];
  const done = Promise.withResolvers();
  const listener = raw => {
    const msg = JSON.parse(raw);
    if (msg.parent_header?.msg_id !== header.msg_id) return;
    messages.push(msg);
    onOutput(msg);
    if (msg.header.msg_type === 'status' && msg.content.execution_state === 'idle') done.resolve();
  };
  ws.on('message', listener);
  const timer = setTimeout(() => done.reject(new Error('No idle reply from ipykernel')), 45000);
  try {
    ws.send(JSON.stringify({ header, parent_header: {}, metadata: {}, channel: 'shell',
      content: { code, silent: false, store_history: true, allow_stdin: false, stop_on_error: true } }));
    await done.promise;
    return messages.map(m => m.content);
  } finally {
    clearTimeout(timer);
    ws.off('message', listener);
  }
}

test('official Notebook 7 assets, live WebSocket execution, rich output, interrupt and file persistence',
  { timeout: 240000 }, async t => {
    const directory = await mkdtemp(join(tmpdir(), 'notebook7-test-'));
    const server = await startServer({ directory });
    const { url, drafts } = server;
    t.after(async () => {
      await server.close();
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    });
    const sources = ['values = [4, 9, 8]', 'raise RuntimeError("skipped")', 'sum(values)'];
    drafts.append(sources.map(source => ({ kind: 'code', source })));
    const name = 'Sales data α.ipynb';
    const folder = 'Data #1/reports';
    await mkdir(join(directory, folder), { recursive: true });
    const { path } = await json(url + 'command', 'POST', { type: 'start', mode: 'new', name, folder });
    const page = await fetch(new URL(path, url));
    const html = await page.text();
    const config = JSON.parse(html.match(/id="jupyter-config-data"[^>]*>(.*?)<\/script>/s)[1]);
    assert.equal(config.appName, 'Jupyter Notebook');
    assert.match(config.appVersion, /^7\./);
    assert.equal(config.notebookPage, 'notebooks');
    assert.equal(config.exposeAppInBrowser, true);
    assert.equal(config.token, '');
    assert.ok(config.federated_extensions.some(e => e.name === '@jupyter-widgets/jupyterlab-manager'));
    assert.match(html, /bridge\.mjs/);
    assert.match(html, /footer\.css/);
    assert.match(await (await fetch(url + 'bridge.mjs')).text(), /footer\.mjs/);
    const asset = html.match(/src="([^"]*\/main\.[^"]+\.js[^"]*)"/)[1];
    assert.ok((await (await fetch(new URL(asset, url))).text()).length > 1000);
    assert.ok((await json(new URL(config.fullSettingsUrl, url))).settings.length > 0);
    const api = url + 'jupyter/api/';
    assert.deepEqual(await json(api + 'kernels'), []);
    const contents = api + 'contents/' + encodeURIComponent(name);
    const notebook = (await json(contents)).content;
    assert.deepEqual(notebook.cells.map(c => c.execution_count), [null, null, null]);
    assert.equal((await json(api + 'kernelspecs')).kernelspecs.python3.spec.display_name, 'Python 3 (Copilot)');
    const session = await json(api + 'sessions', 'POST', {
      path: name, name, type: 'notebook', kernel: { name: 'python3' },
    });
    const kernel = api + 'kernels/' + session.kernel.id;
    const channels = kernel.replace('http:', 'ws:') + '/channels?session_id=' + randomUUID();
    const bad = new WebSocket(channels, { origin: 'https://example.org' });
    await once(bad, 'error');
    const binary = new WebSocket(channels, ['v1.kernel.websocket.jupyter.org'], { origin: new URL(url).origin });
    await once(binary, 'open');
    assert.equal(binary.protocol, 'v1.kernel.websocket.jupyter.org');
    binary.close();
    await once(binary, 'close');
    const ws = new WebSocket(channels, { origin: new URL(url).origin });
    await once(ws, 'open');
    await execute(ws, sources[0]);
    const sum = await execute(ws, sources[2]);
    const result = sum.find(m => m.data);
    assert.equal(result.data['text/plain'], '21');
    assert.equal(result.execution_count, 2);
    const chart = await execute(ws, 'import matplotlib.pyplot as plt\nplt.plot(values)\nplt.show()');
    assert.ok(chart.some(m => m.data?.['image/png']?.startsWith('iVBOR')));
    const working = join(directory, folder);
    const source = "Sam's sales.csv";
    await writeFile(join(working, source), 'Sales\n12345\n');
    const preview = await openDocument(working, { mode: 'file', name: 'Preview', source }, new Drafts());
    const starter = JSON.parse(await readFile(join(working, preview), 'utf8')).cells[0];
    const table = await execute(ws, starter.source);
    assert.ok(table.some(m => m.data?.['text/html']?.includes('<table') && m.data['text/html'].includes('12345')));
    const widget = await execute(ws, 'import ipywidgets as w\nw.IntSlider()');
    assert.ok(widget.some(m => m.data?.['application/vnd.jupyter.widget-view+json']));
    const failure = await execute(ws, '1/0');
    assert.ok(failure.some(m => m.ename === 'ZeroDivisionError'));
    let interrupt;
    const stopped = await execute(ws, 'import time\nprint("started",flush=True)\nfor _ in range(300): time.sleep(0.05)', msg => {
      if (msg.content?.text?.includes('started')) interrupt = json(kernel + '/interrupt', 'POST');
    });
    await interrupt;
    assert.ok(stopped.some(m => m.ename === 'KeyboardInterrupt'));
    notebook.cells[2].outputs = [{ output_type: 'execute_result', ...result }];
    notebook.cells[2].execution_count = 2;
    notebook.metadata.example = 'preserved';
    await json(contents, 'PUT', { type: 'notebook', format: 'json', content: notebook });
    const saved = JSON.parse(await readFile(join(directory, folder, name), 'utf8'));
    assert.equal(saved.metadata.example, 'preserved');
    assert.equal(saved.cells[1].execution_count, null);
    assert.equal([saved.cells[2].outputs[0].data['text/plain']].flat().join(''), '21');
    ws.close();
    await once(ws, 'close');
    await json(api + 'sessions/' + session.id, 'DELETE');
    const { logs } = await json(url + 'logs');
    assert.match(logs, /Jupyter server ready/);
    assert.match(logs, /WebSocket connected/);
    assert.doesNotMatch(logs, /Sales data|127\.0\.0\.1|values =|ZeroDivisionError/);
    assert.deepEqual(await json(api + 'kernels'), []);
    await server.close();
    const reopened = await startServer({ directory });
    try {
      await json(reopened.url + 'command', 'POST', { type: 'start', mode: 'open', name, folder });
      const next = reopened.url + 'jupyter/api/';
      const restored = (await json(next + 'contents/' + encodeURIComponent(name))).content;
      assert.equal(restored.cells[2].outputs[0].data['text/plain'], '21');
      assert.equal(restored.metadata.example, 'preserved');
      assert.deepEqual(await json(next + 'kernels'), []);
      await json(next + 'kernels', 'POST', { name: 'python3' });
    } finally {
      await reopened.close();
    }
    await assert.rejects(fetch(reopened.url + 'state'));
  });
