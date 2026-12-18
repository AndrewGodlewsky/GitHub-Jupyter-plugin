import { readFileSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { join } from 'node:path';

const read = file => readFileSync(new URL('../' + file, import.meta.url), 'utf8');
const { version, repository } = JSON.parse(read('plugin.json'));
const releases = read('CHANGELOG.md').split(/^## /m).slice(1).map(entry => {
  const [heading, ...lines] = entry.split('\n');
  const [version, date] = heading.trim().split(' — ');
  return { version, date, summary: lines.join('\n').trim() };
});
export const info = { version, repository, releases };
const defaults = { codeSize: 'default', showAsk: true, includeOutput: true, theme: 'system' };

function validate(value) {
  const theme = value?.theme ?? 'system';
  if (!['system', 'dark', 'light'].includes(theme) || !['default', '14', '16', '18'].includes(value?.codeSize) ||
      typeof value.showAsk !== 'boolean' || typeof value.includeOutput !== 'boolean') {
    throw new Error('Invalid notebook settings.');
  }
  return { codeSize: value.codeSize, showAsk: value.showAsk, includeOutput: value.includeOutput, theme };
}

// Never collect request bodies, raw log lines, exceptions, file names or URLs.
// Only these fixed event descriptions can cross the diagnostics boundary.
const events = {
  opened: 'Canvas opened', starting: 'Starting Notebook 7', ready: 'Jupyter server ready',
  missing: 'Cannot launch uv. Check installation and PATH.', timeout: 'Jupyter startup timed out',
  failed: 'Jupyter startup failed', stopped: 'Jupyter server stopped',
  document: 'Notebook opened', fileError: 'Notebook creation or open failed',
  listError: 'Unable to list files', proxyError: 'Cannot reach Jupyter',
  socket: 'WebSocket connected', socketError: 'WebSocket connection failed',
  connected: 'Notebook bridge ready', offline: 'Draft connection interrupted',
  recovered: 'Draft connection restored', bridgeError: 'Notebook bridge failed to initialize',
  drafts: 'Draft cells delivered', shareError: 'Copilot request failed',
  settingsError: 'Settings unavailable', refresh: 'Refresh requested',
  saveError: 'Could not save before refresh', importError: 'Notebook import failed',
  clientError: 'Canvas script error', cleared: 'Diagnostics cleared',
};

export function createSupport(directory) {
  const entries = [];
  const path = join(directory, 'settings.json');
  function record(key, status) {
    if (!Object.hasOwn(events, key)) return;
    const suffix = Number.isInteger(status) && status >= 400 && status < 600 ? ' (HTTP ' + status + ')' : '';
    entries.push(new Date().toISOString() + '  ' + events[key] + suffix);
    if (entries.length > 150) entries.shift();
  }
  record('opened');
  return {
    record,
    async settings() {
      try { return validate(JSON.parse(await readFile(path, 'utf8'))); }
      catch (error) {
        if (error.code !== 'ENOENT') record('settingsError');
        return { ...defaults };
      }
    },
    async save(input) {
      const settings = validate(input);
      const temp = path + '.' + randomUUID();
      try {
        await mkdir(directory, { recursive: true });
        await writeFile(temp, JSON.stringify(settings) + '\n', { flag: 'wx', mode: 0o600 });
        await rename(temp, path);
      } catch {
        record('settingsError');
        throw new Error('Unable to save settings. Check Copilot folder permissions.');
      }
      return settings;
    },
    logs() {
      return ['Copilot Jupyter v' + version + ' · ' + process.platform + ' ' + process.arch + ' · Node ' + process.version,
        ...entries].join('\n');
    },
    clear() { entries.length = 0; record('cleared'); },
  };
}
