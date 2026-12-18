import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { JSDOM } from 'jsdom';
import { mountFooter } from '../panel/footer.mjs';
import { createSupport, info } from '../src/support.mjs';
import { startServer } from '../src/server.mjs';

async function fixture(t, notebook = false) {
  const directory = await mkdtemp(join(tmpdir(), 'cj-footer-'));
  const server = await startServer({ directory, settingsDirectory: directory,
    launch: async () => { throw new Error('SECRET notebook.ipynb'); } });
  const dom = new JSDOM('<body' + (notebook ? ' data-notebook="notebooks"' : '') + '></body>');
  const { window } = dom;
  t.after(async () => {
    window.close();
    await server.close();
    await rm(directory, { recursive: true, force: true });
  });
  window.HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  window.HTMLDialogElement.prototype.close = function () { this.open = false; };
  const api = async (route, action) => {
    const response = await fetch(server.url + route, action ? {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-notebook': '1' },
      body: JSON.stringify(action),
    } : {});
    if (!response.ok) throw new Error('Bad request');
    return response.json();
  };
  const { document } = window;
  const footer = mountFooter(document, api);
  await footer.ready;
  const find = selector => document.querySelector(selector);
  const click = (name, root = 'nav') => [...document.querySelectorAll(root + ' button')]
    .find(button => button.textContent === name).onclick();
  return { footer, document, window, directory, api, find, click };
}

test('repository, issue link, release history and launcher refresh match the installation', async t => {
  const { find, click, document, directory } = await fixture(t);
  assert.equal(find('nav a').href, info.repository);
  assert.equal(find('nav a:last-child').href, info.repository + '/issues/new');
  assert.equal(find('nav a:last-child').rel, 'noopener noreferrer');
  click('v' + info.version);
  assert.ok(find('dialog').open);
  for (const entry of info.releases) assert.ok(find('dialog').textContent.includes(entry.summary));
  find('dialog').close();
  let files;
  document.addEventListener('cj-files', event => { files = event.detail; });
  await click('Refresh files');
  assert.deepEqual(files, []);
  const list = document.createElement('div');
  list.id = 'files';
  list.dataset.folder = 'More #1';
  document.body.append(list);
  await mkdir(join(directory, list.dataset.folder));
  await writeFile(join(directory, list.dataset.folder, 'report.csv'), 'x');
  await click('Refresh files');
  assert.deepEqual(files, [{ name: 'report.csv', kind: 'file' }]);
});

test('settings take effect immediately and persist for the next canvas without arbitrary fields', async t => {
  const { find, click, directory, api, document, window, footer } = await fixture(t, true);
  const themes = [];
  window.jupyterapp = { commands: { hasCommand: () => true, execute: async (id, args) => themes.push([id, args.theme]) } };
  document.body.dataset.jpThemeLight = 'true';
  footer.connect({});
  click('Settings');
  find('select').value = '16';
  document.querySelectorAll('select')[1].value = 'dark';
  for (const option of document.querySelectorAll('input')) option.checked = false;
  await click('Save settings', 'dialog');
  assert.equal(document.body.dataset.cjSize, '16');
  assert.ok(document.body.classList.contains('cj-hide-ask'));
  assert.deepEqual(themes, [['apputils:change-theme', 'JupyterLab Dark']]);
  assert.equal(document.documentElement.style.colorScheme, 'dark');
  const expected = { codeSize: '16', showAsk: false, includeOutput: false, theme: 'dark' };
  assert.deepEqual(await createSupport(directory).settings(), expected);
  await assert.rejects(api('command', { type: 'settings', settings: { ...expected, codeSize: 'secret' } }));
  assert.deepEqual(JSON.parse(await readFile(join(directory, 'settings.json'), 'utf8')), expected);
  await assert.rejects(api('command', { type: 'settings', settings: { ...expected, theme: 'invalid' } }));
  await writeFile(join(directory, 'settings.json'), JSON.stringify({ codeSize: '14', showAsk: true, includeOutput: false }));
  assert.deepEqual(await createSupport(directory).settings(), { codeSize: '14', showAsk: true, includeOutput: false, theme: 'system' });
});

test('diagnostics stay bounded and exclude untrusted request values and error messages', async t => {
  const { api, directory } = await fixture(t);
  await assert.rejects(api('command', { type: 'start', name: 'SECRET', mode: 'new' }));
  await api('command', { type: 'event', event: 'SECRET' });
  const { logs } = await api('logs');
  assert.match(logs, /Jupyter startup failed/);
  assert.ok(!logs.includes(directory));
  assert.doesNotMatch(logs, /SECRET|\.ipynb|127\.0\.0\.1/);
  const support = createSupport(directory);
  for (let i = 0; i < 200; i++) support.record('proxyError', 502);
  assert.equal(support.logs().split('\n').length, 151);
  assert.match(support.logs(), /HTTP 502/);
  assert.doesNotMatch(support.logs(), /Canvas opened/);
  const cleared = await api('command', { type: 'clearLogs' });
  assert.doesNotMatch(cleared.logs, /startup failed/);
});

test('copy logs writes only the preview, with text selection when clipboard access fails', async t => {
  const { window, find, click } = await fixture(t);
  click('Show logs');
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Logs did not load')), 4000);
    const observer = new window.MutationObserver(() => {
      if (!find('.cj-primary').disabled) {
        observer.disconnect();
        clearTimeout(timeout);
        resolve();
      }
    });
    observer.observe(find('.cj-primary'), { attributes: true });
  });
  const area = find('textarea');
  assert.match(area.value, /Canvas opened/);
  let copied;
  window.navigator.clipboard = { writeText: async text => { copied = text; } };
  await click('Copy logs', 'dialog');
  assert.equal(copied, area.value);
  window.navigator.clipboard = undefined;
  await click('Copy logs', 'dialog');
  assert.equal(area.selectionStart, 0);
  assert.equal(area.selectionEnd, area.value.length);
});

test('refresh protects busy kernels, unsaved notebooks and failed saves', async t => {
  const { footer, click, find } = await fixture(t, true);
  const kernel = { status: 'busy' };
  let attempts = 0;
  footer.connect({
    sessionContext: { session: { kernel } },
    context: { model: { dirty: true }, save: async () => { attempts++; throw new Error('Failed'); } },
  });
  await click('Reload notebook…');
  assert.match(find('#cj-toast').textContent, /kernel/);
  assert.equal(attempts, 0);
  kernel.status = 'idle';
  await click('Reload notebook…');
  assert.ok(find('dialog').open);
  click('Cancel', 'dialog');
  assert.equal(attempts, 0);
  await click('Reload notebook…');
  await click('Save and reload', 'dialog');
  assert.equal(attempts, 1);
  assert.match(find('#cj-toast').textContent, /Save did not complete/);
});

test('notebook refresh navigates to the current path only after saving succeeds', async t => {
  const dom = new JSDOM('<body data-notebook="notebooks"></body>');
  const { document, HTMLDialogElement } = dom.window;
  t.after(() => dom.window.close());
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  const model = { dirty: true };
  const navigations = [];
  const api = async route => route === 'support'
    ? { ...info, settings: { codeSize: 'default', showAsk: true, includeOutput: false } }
    : { path: '/notebooks/Renamed.ipynb' };
  const footer = mountFooter(document, api, path => navigations.push(path));
  await footer.ready;
  footer.connect({ context: { model, save: async () => { model.dirty = false; } } });
  await document.querySelector('nav svg').parentElement.onclick();
  assert.deepEqual(navigations, []);
  await document.querySelector('dialog .cj-primary').onclick();
  assert.equal(model.dirty, false);
  assert.deepEqual(navigations, ['/notebooks/Renamed.ipynb']);
  await document.querySelector('nav svg').parentElement.onclick();
  assert.match(document.querySelector('dialog').textContent, /clears checked cells, watches/);
  assert.equal(document.querySelector('dialog .cj-primary').textContent, 'Reload notebook');
  document.querySelector('dialog').close();
  assert.equal(navigations.length, 1);
});
