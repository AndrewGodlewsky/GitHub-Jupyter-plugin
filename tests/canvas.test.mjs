import assert from 'node:assert/strict';
import test from 'node:test';
import { createCanvas } from '@microsoft/copilot-sdk/extension';
import { registerCanvas } from '../src/canvas.mjs';
import { startServer } from '../src/server.mjs';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';

test('SDK canvas isolates instances, only exposes append, reuses opens and rejects foreign sessions', async t => {
  let canvas;
  const ctx = { sessionId: 'a', instanceId: 'one', input: { title: 'Demo' } };
  const extension = await registerCanvas({ createCanvas, joinSession: async config => {
    [canvas] = config.canvases;
    return { sessionId: 'a', rpc: { metadata: { snapshot: async () => ({
      sessionId: 'a', isRemote: false, workingDirectory: process.cwd(),
    }) } } };
  } });
  t.after(() => extension.dispose());
  assert.deepEqual([...canvas.actionHandlers.keys()], ['append_cells']);
  const [a, b] = await Promise.all([canvas.open(ctx), canvas.open(ctx)]);
  assert.equal(a.url, b.url);
  const other = await canvas.open({ ...ctx, instanceId: 'two' });
  const append = canvas.actionHandlers.get('append_cells');
  const input = { cells: [{ kind: 'code', source: '1+2' }] };
  await assert.rejects(append({ ...ctx, sessionId: 'b', input }), /mismatch/);
  assert.deepEqual(await append({ ...ctx, input }), { added: 1, executed: false });
  const state = await (await fetch(a.url + 'state')).json();
  assert.equal(state.path, undefined);
  assert.equal((await (await fetch(a.url + 'drafts')).json()).cells[0].execution_count, null);
  assert.equal(state.directory, process.cwd());
  assert.equal((await (await fetch(other.url + 'drafts')).json()).cells.length, 0);
  await canvas.onClose(ctx);
  await assert.rejects(append({ ...ctx, input }), /Open/);
});

test('server requires private route, rejects cross-origin and non-JSON requests, serves only panel assets', async t => {
  const server = await startServer({ directory: process.cwd() });
  t.after(() => server.close());
  const url = server.url;
  assert.equal(new URL(url).hostname, '127.0.0.1');
  for (const route of ['', 'notebook.svg', 'app.js', 'bridge.mjs', 'style.css', 'footer.mjs', 'footer.css',
    'workspace.mjs', 'workspace.css', 'files.html', 'tools.mjs', 'inspect.mjs']) {
    const response = await fetch(url + route);
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-security-policy'), /default-src 'none'/);
    await response.text();
  }
  assert.equal((await fetch(new URL('/state', url))).status, 404);
  assert.equal((await fetch(url + 'src/kernel.py')).status, 404);
  assert.equal((await fetch(url + 'state', { headers: { Origin: 'https://example.org' } })).status, 404);
  assert.equal((await fetch(url + 'command', { method: 'POST', body: '{}' })).status, 400);
  assert.equal((await fetch(url + 'jupyter/api/kernels')).status, 404);
});

test('local installer copies a complete standalone runtime and refuses to overwrite existing installs', async t => {
  const home = await mkdtemp(join(tmpdir(), 'jupyter-install-'));
  t.after(() => rm(home, { recursive: true, force: true }));
  const install = () => execFileSync(process.execPath, ['scripts/install-local.mjs'],
    { env: { ...process.env, COPILOT_HOME: home }, stdio: 'pipe' });
  install();
  for (const path of ['extension.mjs', 'src/kernel.py.lock', 'panel/app.js', 'panel/bridge.mjs', 'assets/notebook.svg',
    'plugin.json', 'CHANGELOG.md', 'src/support.mjs', 'panel/footer.mjs', 'panel/footer.css', 'panel/workspace.mjs', 'panel/workspace.css',
    'src/step_kernel.py', 'src/source.mjs', 'panel/tools.mjs', 'panel/inspect.mjs',
    'com.github.copilot/extensions/jupyter/extension.mjs']) {
    assert.ok((await readFile(join(home, 'extensions', 'copilot-jupyter', path))).length);
  }
  assert.match(await readFile(join(home, 'skills/notebook/SKILL.md'), 'utf8'), /append_cells/);
  assert.throws(install, /Already exists/);
});
