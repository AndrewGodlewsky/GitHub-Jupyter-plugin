import { randomUUID } from 'node:crypto';
import { Kernel } from './kernel.mjs';

function validateSource(source) {
  if (typeof source !== 'string' || source.length > 50_000) throw new Error('Limit each cell to 50,000 characters.');
  return source.replace(/\r\n?/g, '\n');
}

function newCell({ kind, source }, author) {
  if (!['code', 'markdown'].includes(kind)) throw new Error('Only Python and Markdown cells are supported.');
  return { id: randomUUID(), kind, source: validateSource(source), author,
    outputs: [], count: null, state: 'draft', elapsed: null };
}

function title(value) {
  if (typeof value !== 'string' || value.length > 120) throw new Error('Use a title up to 120 characters.');
  return value.trim() || 'Untitled notebook';
}

export function exportNotebook({ cells }) {
  return {
    nbformat: 4, nbformat_minor: 5,
    metadata: { kernelspec: { name: 'python3', language: 'python', display_name: 'Python 3' } },
    cells: cells.map(({ id, kind, source, outputs, count }) => ({
      id, cell_type: kind, metadata: {}, source,
      ...(kind === 'code' ? { execution_count: count, outputs } : {}),
    })),
  };
}

export class Notebook {
  cells = [];
  revision = 0;
  status = 'Offline';
  #kernel;
  #batch;
  #create;
  #send;
  #notify;

  constructor({ name, directory, send, notify = () => {}, create = (...args) => new Kernel(...args) }) {
    this.name = title(name ?? '');
    this.directory = directory;
    this.#create = create;
    this.#notify = notify;
    this.#send = send;
  }

  snapshot() {
    return { name: this.name, directory: this.directory, status: this.status, cells: this.cells,
      revision: this.revision, canAsk: Boolean(this.#send), busy: Boolean(this.#batch) };
  }

  #changed() {
    this.revision++;
    this.#notify(this.revision);
  }

  append(items, author = 'Copilot') {
    if (!Array.isArray(items) || !items.length || items.length + this.cells.length > 200) {
      throw new Error('Add at least one cell, up to 200 cells per notebook.');
    }
    const cells = items.map(item => newCell(item, author));
    this.cells.push(...cells);
    this.#changed();
    return cells.map(cell => cell.id);
  }

  #cell(id) {
    const cell = this.cells.find(item => item.id === id);
    if (!cell) throw new Error('Cell not found. Refresh your notebook.');
    return cell;
  }

  async command(action) {
    const { type, id } = action;
    if (type === 'interrupt') {
      if (this.#batch) {
        if (this.status === 'Starting') return this.close();
        this.#batch.cancelled = true;
        this.status = 'Stopping';
        this.#kernel?.interrupt();
        this.#changed();
      }
      return;
    }
    if (type === 'restart') return this.close();
    if (type === 'add') return this.append(action.cells, 'You');
    if (type === 'rename') this.name = title(action.name);
    else if (type === 'import') {
      if (this.#batch) throw new Error('Stop execution before opening another notebook.');
      if (action.revision !== this.revision) throw new Error('Notebook changed. Review it before replacing.');
      const { nbformat, cells, metadata } = action.document;
      const language = metadata?.kernelspec?.language || metadata?.language_info?.name;
      if (nbformat !== 4 || !Array.isArray(cells) || cells.length > 200 || (language && !/^python(3)?$/i.test(language))) {
        throw new Error('Open a Python notebook in nbformat 4 with up to 200 cells.');
      }
      const imported = cells.map(({ cell_type, source }) => newCell({
        kind: cell_type, source: Array.isArray(source) && source.every(s => typeof s === 'string') ? source.join('') : source,
      }, 'Imported'));
      const name = title(action.name);
      this.#reset();
      this.cells = imported;
      this.name = name;
    } else if (type === 'run') {
      if (this.#batch) throw new Error('A run is already in progress.');
      if (!Array.isArray(action.cells) || !action.cells.length) throw new Error('Choose cells to run.');
      const chosen = new Map(action.cells.map(item => [item.id, item.source]));
      const cells = this.cells.filter(cell => chosen.has(cell.id));
      if (cells.length !== action.cells.length || cells.some(cell => cell.kind !== 'code' ||
          !cell.source.trim() || cell.source !== chosen.get(cell.id))) {
        throw new Error('Check the selected code and try again.');
      }
      const batch = this.#batch = { cells, cancelled: false };
      void this.#run(batch);
      return;
    } else {
      const cell = this.#cell(id);
      if (this.#batch?.cells.includes(cell)) throw new Error('Wait for the selected cells to finish.');
      if (type === 'edit') {
        if (cell.source !== action.previous) throw new Error('Source changed elsewhere. Reload to review.');
        Object.assign(cell, newCell({ kind: cell.kind, source: action.source }, 'You'), { id });
      } else if (type === 'delete') {
        this.cells.splice(this.cells.indexOf(cell), 1);
      } else if (type === 'clear') {
        cell.outputs = [];
      } else if (type === 'ask' && this.#send) {
        const output = cell.outputs.map(o => o.text ?? o.traceback?.join('\n') ?? o.data?.['text/plain']).join('\n');
        await this.#send(JSON.stringify({ source: cell.source, output: output.slice(-4000) }));
        return;
      } else throw new Error('Unknown action.');
    }
    this.#changed();
  }

  async #run(batch) {
    for (const cell of batch.cells) {
      if (batch.cancelled) break;
      Object.assign(cell, { outputs: [], count: null, state: 'running', elapsed: null });
      this.status = this.#kernel ? 'Running' : 'Starting';
      this.#changed();
      let clearNext = false;
      const start = Date.now();
      try {
        if (!this.#kernel) {
          const kernel = this.#create(this.directory, () => {
            if (this.#kernel === kernel) {
              this.#kernel = null;
              this.status = 'Offline';
              this.#changed();
            }
          });
          this.#kernel = kernel;
        }
        const result = await this.#kernel.run(cell.source, event => {
          if (this.#batch !== batch) return;
          if (event.ready) {
            this.status = 'Running';
            if (batch.cancelled) this.#kernel.interrupt();
          }
          if (event.count != null) cell.count = event.count;
          if (event.clear) {
            clearNext = event.wait;
            if (!clearNext) cell.outputs = [];
          }
          if (event.output) {
            if (clearNext) cell.outputs = [];
            clearNext = false;
            const last = cell.outputs.at(-1);
            if (event.output.output_type === 'stream' && last?.name === event.output.name) last.text += event.output.text;
            else cell.outputs.push(event.output);
          }
          this.#changed();
        });
        if (this.#batch !== batch) return;
        cell.state = result.failed ? 'error' : 'done';
        cell.count = result.count;
      } catch (error) {
        if (this.#batch !== batch) return;
        this.#reset();
        cell.state = 'error';
        cell.outputs.push({ output_type: 'stream', name: 'stderr', text: error.message });
      }
      cell.elapsed = Date.now() - start;
      if (cell.state === 'error') break;
    }
    if (this.#batch === batch) {
      this.#batch = null;
      this.status = this.#kernel ? 'Idle' : 'Offline';
      this.#changed();
    }
  }

  #reset() {
    const kernel = this.#kernel;
    this.#kernel = null;
    this.status = 'Offline';
    return kernel?.close();
  }

  async close() {
    this.#batch = null;
    for (const cell of this.cells) {
      if (cell.state === 'running') cell.state = 'stopped';
      else if (cell.count != null) cell.state = 'previous';
    }
    const stopped = this.#reset();
    this.#changed();
    await stopped;
  }
}
