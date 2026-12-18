import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { info } from '../src/support.mjs';

const read = path => readFileSync(path, 'utf8');
const json = path => JSON.parse(read(path));
const pkg = json('package.json');
const lock = json('package-lock.json');
const plugin = json('plugin.json');
const marketplace = json('.github/plugin/marketplace.json');
const [entry] = marketplace.plugins;
assert.equal(marketplace.plugins.length, 1);
assert.equal(entry.source, './');
assert.match(pkg.version, /^\d+\.\d+\.\d+$/);
for (const item of [lock, lock.packages[''], plugin, entry]) {
  assert.equal(item.name, pkg.name);
  assert.equal(item.version, pkg.version);
}
assert.equal(marketplace.name, pkg.name);
assert.equal(Object.keys(pkg.dependencies ?? {}).length, 0);
assert.ok(read('CHANGELOG.md').startsWith('# Changelog\n\n## ' + pkg.version + ' '));
assert.equal(info.releases[0].version, pkg.version);
assert.ok(info.releases.every(note => note.date && note.summary));
assert.ok(read('skills/notebook/SKILL.md').includes('append_cells'));
for (const path of [plugin.extensions['com.github.copilot'].logo, 'panel/index.html', 'panel/style.css', 'panel/bridge.mjs', 'panel/footer.mjs', 'panel/footer.css',
  'panel/workspace.mjs', 'panel/workspace.css', 'panel/inspect.mjs', 'panel/tools.mjs', 'src/source.mjs', 'src/step_kernel.py',
  'com.github.copilot/extensions/jupyter/extension.mjs', 'AGENTS.md', 'src/kernel.py.lock']) {
  assert.ok(existsSync(path), 'Missing file ' + path);
}
for (const dir of ['com.github.copilot', 'src', 'panel', 'tests', 'scripts']) {
  for (const name of readdirSync(dir, { recursive: true })) {
    if (/\.m?js$/.test(name)) execFileSync(process.execPath, ['--check', dir + '/' + name], { stdio: 'inherit' });
  }
}
execFileSync('uv', ['lock', '--no-config', '--script', 'src/kernel.py', '--check'], { stdio: 'inherit' });
console.log('Verified runtime files, syntax, Python lock, marketplace and version ' + pkg.version);
