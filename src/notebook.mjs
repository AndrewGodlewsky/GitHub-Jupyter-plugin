import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';

export function suggestedName(value) {
  if (typeof value !== 'string') return 'Untitled';
  return value.replace(/\.ipynb$/i, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-')
    .slice(0, 100).trim().replace(/^\.+|[. ]+$/g, '') || 'Untitled';
}

function filename(value) {
  if (typeof value !== 'string' || !value || value.startsWith('.') ||
      /[<>:"/\\|?*\x00-\x1f]/.test(value) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(value)) {
    throw new Error('Use a notebook filename without folders or reserved characters.');
  }
  return /\.ipynb$/i.test(value) ? value : value + '.ipynb';
}

function checkPart(part) {
  if (typeof part !== 'string' || !part || part === '.' || part === '..' || /[/\\:\x00]/.test(part) ||
      (process.platform === 'win32' && (/[. ]$/.test(part) || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part)))) {
    throw new Error('Choose an item inside the working folder.');
  }
}

export async function resolveFolder(root, folder = '') {
  if (typeof folder !== 'string') throw new Error('Invalid folder.');
  const base = await realpath(root);
  let current = base;
  for (const part of folder ? folder.split('/') : []) {
    checkPart(part);
    current = join(current, part);
    if (!(await lstat(current)).isDirectory()) throw new Error('Choose a regular folder, not a link.');
  }
  const target = await realpath(current);
  const diff = relative(base, target);
  if (isAbsolute(diff) || diff === '..' || diff.startsWith('..' + sep)) throw new Error('Folder outside project.');
  return target;
}

export async function listFolder(root, folder = '') {
  const directory = await resolveFolder(root, folder);
  const entries = await readdir(directory, { withFileTypes: true });
  const files = entries.map(item => ({
    name: item.name,
    kind: item.isDirectory() ? 'folder' : !item.isFile() ? 'link' :
      /\.ipynb$/i.test(item.name) ? 'notebook' : 'file',
  }));
  const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
  files.sort((a, b) => Number(b.kind === 'folder') - Number(a.kind === 'folder') || order.compare(a.name, b.name));
  return { directory, root: basename(root) || root, folder, files };
}

async function regularFile(directory, name) {
  checkPart(name);
  const path = join(directory, name);
  if (!(await lstat(path)).isFile()) throw new Error('Choose a regular file.');
  return path;
}

async function starterCells(directory, source) {
  const path = await regularFile(directory, source);
  const extension = extname(source).toLowerCase();
  const code = text => ({ id: randomUUID(), cell_type: 'code', metadata: {}, source: text, outputs: [], execution_count: null });
  if (extension === '.py') {
    const handle = await open(path, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > 2_000_000) throw new Error('Choose a Python script under 2 MB.');
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true }).decode(await handle.readFile()); }
      catch { throw new Error('Choose a UTF-8 Python script.'); }
      const blocks = text.replace(/\r\n?/g, '\n').split(/^#[ \t]*%%[^\n]*(?:\n|$)/m).filter(block => block.trim());
      return blocks.length ? blocks.map(code) : [code('')];
    } finally { await handle.close(); }
  }

  // Serialize the filename as a string literal, never as Python syntax.
  const setup = 'from pathlib import Path\nfile = Path(' + JSON.stringify(source) + ')\n';
  if (extension === '.csv' || extension === '.tsv') {
    const separator = extension === '.tsv' ? ', sep="\\t"' : '';
    return [code(setup + 'import pandas as pd\npreview = pd.read_csv(file' + separator + ', nrows=100)\npreview.head()')];
  }
  if (['.md', '.txt', '.json', '.jsonl', '.log', '.xml', '.yaml', '.yml'].includes(extension)) {
    return [code(setup + 'with file.open(encoding="utf-8", errors="replace") as stream:\n    print(stream.read(2000))')];
  }
  return [code(setup + 'print(file.name, file.stat().st_size, "bytes")')];
}

export class Drafts {
  #cells = [];
  get pending() { return [...this.#cells]; }
  append(items) {
    if (!Array.isArray(items) || !items.length || items.length + this.#cells.length > 200) {
      throw new Error('Submit 1–200 cells and wait for pending drafts to load.');
    }
    const cells = items.map(({ kind, source }) => {
      if (!['code', 'markdown'].includes(kind) || typeof source !== 'string' || source.length > 50000) {
        throw new Error('Expected Python or Markdown source up to 50,000 characters.');
      }
      return { id: randomUUID(), cell_type: kind, source: source.replace(/\r\n?/g, '\n'), metadata: {},
        ...(kind === 'code' ? { outputs: [], execution_count: null } : {}) };
    });
    this.#cells.push(...cells);
    return cells.map(cell => cell.id);
  }

  acknowledge(ids) {
    const delivered = new Set(ids);
    this.#cells = this.#cells.filter(cell => !delivered.has(cell.id));
  }
}

// Only the launcher's explicit user action can create a file. Once opened,
// edits (including later drafts) always go through Jupyter's document model.
export async function openDocument(directory, action, drafts) {
  const name = filename(action.name);
  if (action.mode === 'open') {
    await regularFile(directory, name);
    return name;
  }
  const starter = action.mode === 'file' ? await starterCells(directory, action.source) : [];
  const initial = ['new', 'file'].includes(action.mode) ? drafts.pending : [];
  let document;
  if (action.mode === 'new' || action.mode === 'file') {
    document = { nbformat: 4, nbformat_minor: 5,
      metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3 (Copilot)' } },
      cells: [...starter, ...initial] };
  } else if (action.mode === 'copy') {
    document = action.document;
    if (document?.nbformat !== 4 || !Array.isArray(document.cells)) throw new Error('Choose an nbformat 4 notebook.');
  } else throw new Error('Choose New, Open or Import.');

  const stem = name.slice(0, -6);
  for (let i = 0; i < 1000; i++) {
    const candidate = i === 0 ? name : stem + ' (' + i + ').ipynb';
    try {
      await writeFile(join(directory, candidate), JSON.stringify(document, null, 1) + '\n', { flag: 'wx', mode: 0o600 });
      drafts.acknowledge(initial.map(cell => cell.id));
      return candidate;
    } catch (error) {
      if (error.code !== 'EEXIST') throw new Error('Cannot create a notebook here. Check the filename and folder permissions.');
    }
  }
  throw new Error('Choose another notebook name.');
}
