import { randomUUID } from 'node:crypto';
import { lstat, open, readdir, realpath, writeFile } from 'node:fs/promises';
import { basename, extname, isAbsolute, join, relative, sep } from 'node:path';
import { languages, sourceLink } from './source.mjs';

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

async function readNotebookCopy(directory, source) {
  if (typeof source !== 'string' || !/\.ipynb$/i.test(source) || source.startsWith('.')) {
    throw new Error('Choose a notebook from Files.');
  }
  const handle = await open(await regularFile(directory, source), 'r');
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size > 50_000_000) throw new Error('Open notebooks over 50 MB in place.');
    const text = await handle.readFile('utf8');
    try { return JSON.parse(text); }
    catch { throw new Error('Choose a valid .ipynb file.'); }
  } finally { await handle.close(); }
}

async function starterCells(directory, source, splitId, link) {
  const path = await regularFile(directory, source);
  const extension = extname(source).toLowerCase();
  const code = text => ({ id: randomUUID(), cell_type: 'code', metadata: {}, source: text, outputs: [], execution_count: null });
  if (Object.hasOwn(languages, extension) || splitId) {
    const handle = await open(path, 'r');
    try {
      const stat = await handle.stat();
      if (!stat.isFile() || stat.size > (splitId ? 200_000 : 2_000_000)) {
        throw new Error(splitId ? 'Split a UTF-8 text file up to 50,000 characters.' : 'Choose a script under 2 MB.');
      }
      let text;
      try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(await handle.readFile()); }
      catch { throw new Error('Choose a UTF-8 text file.'); }
      const original = text;
      const linked = cells => {
        if (Object.hasOwn(languages, extension)) link?.(sourceLink(path, original, languages[extension], cells));
        return cells;
      };
      text = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
      if (splitId) {
        if (text.includes('\0') || !text.trim() || text.length > 50000) {
          throw new Error('Split a nonempty UTF-8 text file up to 50,000 characters.');
        }
        // Raw source cannot run, even if the user selects Run All before reviewing the split.
        return linked([{ id: splitId, cell_type: 'raw', metadata: {}, source: text }]);
      }
      if (languages[extension]) return linked([code(languages[extension] + text)]);
      const blocks = text.split(/^#[ \t]*%%[^\n]*(?:\n|$)/m).filter(block => block.trim());
      return linked(blocks.length ? blocks.map(code) : [code('')]);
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
  focus;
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

  async share(action, send) {
    const { cellId, source, kind, split, instruction = '', output = '' } = action;
    if (typeof cellId !== 'string' || !cellId || cellId.length > 128 ||
        !['code', 'markdown', 'raw'].includes(kind) || typeof source !== 'string' || source.length > 50000 ||
        typeof instruction !== 'string' || instruction.length > (split ? 2200 : 2000) || typeof output !== 'string') {
      throw new Error('Choose a cell up to 50,000 characters and a message up to 2,000 characters.');
    }
    if (this.focus?.proposal) throw new Error('Review or dismiss the current suggestion first.');
    const purpose = action.purpose ?? 'edit';
    if (!['edit', 'tests', 'combine', 'reorganize', 'discuss'].includes(purpose)) throw new Error('Unknown request.');
    if (split && (!source.trim() || source.includes('\0') || purpose !== 'edit' || action.selection)) {
      throw new Error('Choose a nonempty text file or a cell containing code to split.');
    }
    if (action.fromFile && (!split || kind !== 'code')) throw new Error('Choose an empty code cell for the file split.');
    let selection;
    if (action.selection) {
      if (!Array.isArray(action.selection) || action.selection.length < 2 || action.selection.length > 30 ||
          action.selection[0].cellId !== cellId || action.selection[0].source !== source ||
          new Set(action.selection.map(c => c.cellId)).size !== action.selection.length ||
          action.selection.some(c => typeof c.cellId !== 'string' || !c.cellId || c.cellId.length > 128 ||
            !['code', 'markdown'].includes(c.kind) || typeof c.source !== 'string' || typeof c.output !== 'string') ||
          action.selection.reduce((n, c) => n + c.source.length, 0) > 100000) {
        throw new Error('Choose up to 30 cells totaling at most 100,000 characters.');
      }
      selection = action.selection.map(c => ({ cellId: c.cellId, kind: c.kind, source: c.source, output: c.output.slice(-4000) }));
    }
    const focus = { requestId: randomUUID(), cellId, kind, source, split: Boolean(split), purpose, selection,
      fromFile: Boolean(action.fromFile) };
    const previous = this.focus;
    this.focus = focus;
    try {
      await send(JSON.stringify(selection?.map(({ kind, source, output }) => ({ kind, source, output })) ??
        { kind, source, output: output.slice(-4000) }),
      { requestId: focus.requestId, split: focus.split, instruction, purpose });
    } catch {
      if (this.focus === focus) this.focus = previous;
      throw new Error('Could not send to Copilot.');
    }
  }

  propose(requestId, cells) {
    const focus = this.focus;
    if (!focus || focus.requestId !== requestId) throw new Error('That chat target has expired. Choose Talk to AI again.');
    if (focus.proposal) throw new Error('A suggestion is waiting for review.');
    const proposal = new Drafts();
    proposal.append(cells);
    if (focus.purpose === 'discuss') throw new Error('Answer this question in chat.');
    if (focus.purpose === 'combine' && cells.length !== 1) throw new Error('Return one combined cell.');
    if (focus.purpose === 'tests' && !cells.some(c => c.kind === 'code')) throw new Error('Include runnable tests.');
    if (!focus.split && focus.purpose === 'edit' && (cells.length !== 1 || (focus.kind !== 'raw' && cells[0].kind !== focus.kind))) {
      throw new Error('Return one replacement of the same cell type.');
    }
    if (focus.split && cells.filter(c => c.kind === 'code' && c.source.trim()).length < 2) {
      throw new Error('Return at least two nonempty Python code cells in one proposal. Separate setup from the result.');
    }
    focus.proposal = { id: randomUUID(), cells: proposal.pending };
  }

  review({ requestId, proposalId, decision }) {
    const focus = this.focus;
    if (!focus || requestId !== focus.requestId || focus.proposal?.id !== proposalId) {
      throw new Error('This suggestion is no longer current.');
    }
    if (decision === 'end' || (decision === 'dismiss' && focus.split && focus.proposal)) this.focus = undefined;
    else if (focus.proposal && ['apply', 'dismiss'].includes(decision)) {
      if (decision === 'apply') {
        if (focus.split || focus.kind === 'raw' || focus.purpose !== 'edit') this.focus = undefined;
        else focus.source = focus.proposal.cells[0].source;
      }
      delete focus.proposal;
    } else throw new Error('Choose an action for the current suggestion.');
  }
}

// Only the launcher's explicit user action can create a file. Once opened,
// edits (including later drafts) always go through Jupyter's document model.
export async function openDocument(directory, action, drafts, link) {
  const name = filename(action.name);
  if (action.mode === 'open') {
    await regularFile(directory, name);
    return name;
  }
  const starter = ['file', 'split'].includes(action.mode)
    ? await starterCells(directory, action.source, action.mode === 'split' ? action.splitId ?? randomUUID() : undefined, link) : [];
  if (action.mode === 'example') {
    const example = new Drafts();
    example.append([
      { kind: 'markdown', source: '## A week in focus\nRun the first Python cell to define the hours. Skip the average if you only want the chart.' },
      { kind: 'code', source: 'hours = [2, 5, 3, 8, 6]\nhours' },
      { kind: 'code', source: 'print(f"Daily average: {sum(hours) / len(hours):.1f} hours")' },
      { kind: 'code', source: 'import matplotlib.pyplot as plt\nplt.plot(hours, "o-", color="#db5825")\nplt.ylabel("Focus hours")\nplt.show()' },
    ]);
    starter.push(...example.pending);
  }
  const fresh = ['new', 'file', 'split', 'example'].includes(action.mode);
  const initial = fresh ? drafts.pending : [];
  let document;
  if (fresh) {
    document = { nbformat: 4, nbformat_minor: 5,
      metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3 (Copilot)' } },
      cells: [...starter, ...initial] };
  } else if (action.mode === 'copy' || action.mode === 'duplicate') {
    document = action.mode === 'duplicate' ? await readNotebookCopy(directory, action.source) : action.document;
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
