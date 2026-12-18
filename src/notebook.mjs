import { randomUUID } from 'node:crypto';
import { lstat, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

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

export async function notebooks(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  return entries.filter(item => item.isFile() && !item.name.startsWith('.') && /\.ipynb$/i.test(item.name))
    .map(item => item.name).sort();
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
    if (!(await lstat(join(directory, name))).isFile()) throw new Error('Choose a regular notebook file.');
    return name;
  }
  const initial = action.mode === 'new' ? drafts.pending : [];
  let document;
  if (action.mode === 'new') {
    document = { nbformat: 4, nbformat_minor: 5,
      metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3 (Copilot)' } },
      cells: initial };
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
