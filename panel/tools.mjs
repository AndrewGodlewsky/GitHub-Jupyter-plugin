import { prerequisites, query, snapshot } from './inspect.mjs';

export const languages = { Python: '', JavaScript: '%%jsnode\n', TypeScript: '%%typescript\n',
  PowerShell: '%%powershell\n', SQL: '%%sql\n' };

export function languageOf(source) {
  return Object.keys(languages).find(k => languages[k] && source.startsWith(languages[k])) ?? 'Python';
}

export function diffLines(before, after, firstLine) {
  const a = before.split('\n'), b = after.split('\n');
  let start = 0, tail = 0;
  while (start < Math.min(a.length, b.length) && a[start] === b[start]) start++;
  while (tail < Math.min(a.length, b.length) - start && a.at(-1 - tail) === b.at(-1 - tail)) tail++;
  return [
    '@@ line ' + (firstLine + start) + ' @@',
    ...a.slice(Math.max(0, start - 2), start).map(s => '  ' + s),
    ...a.slice(start, a.length - tail).map(s => '- ' + s),
    ...b.slice(start, b.length - tail).map(s => '+ ' + s),
    ...a.slice(a.length - tail, a.length - tail + 2).map(s => '  ' + s),
  ];
}

function replaceSource(cell, source) {
  cell.setSource(source);
  if (cell.cell_type === 'code') {
    cell.setOutputs([]);
    cell.execution_count = null;
  }
}

export function cellTools({ model, tracker, api, share, kernel, busy, execute, canChat, tell, el, button, dialog, deleteCell, hasProposal }) {
  let link;
  const close = box => button('Close', () => box.close());
  const requireIdle = () => { if (busy()) throw new Error('Wait for the current step to finish.'); };
  function show(title, build) {
    const box = dialog(title);
    const status = el('p');
    status.setAttribute('role', 'alert');
    const actions = el('div', '', 'cj-actions');
    actions.append(close(box));
    const action = (label, fn, cls) => {
      const control = button(label, async () => {
        control.disabled = true;
        try { await fn(); }
        catch (error) { status.textContent = error.message; }
        finally { control.disabled = false; }
      }, cls);
      return control;
    };
    build(box, actions, action);
    box.append(status, actions);
    box.showModal();
  }

  async function steps(cell, copy) {
    requireIdle();
    const entries = model.cells.filter(c => c.cell_type === 'code').map(c => ({ cell: c, source: c.getSource() }));
    const index = entries.findIndex(item => item.cell === cell);
    if (index < 0) throw new Error('Select a code cell.');
    const sources = entries.slice(0, index + 1).map(item => item.source);
    const { parents, uncertain } = await query(kernel(), { op: 'dependencies', sources });
    const picked = prerequisites(parents, index).map(i => entries[i]);
    const check = () => {
      const now = model.cells.filter(c => c.cell_type === 'code');
      if (sources.some((s, i) => now[i] !== entries[i].cell || now[i].getSource() !== s)) {
        throw new Error('The notebook changed. Open the preview again.');
      }
    };
    check();
    show(copy ? 'Copy standalone code' : 'Run with dependencies', (box, actions, action) => {
      box.append(el('p', 'Estimated from earlier definitions. Check for missing setup, mutations and side effects.' +
        (uncertain.length ? ' Some steps could not be analyzed.' : '')));
      box.append(el('p', 'Cells ' + picked.map(item => model.cells.indexOf(item.cell) + 1).join(' → ')));
      const code = picked.map(item => copy ? item.source.slice(languages[languageOf(item.source)].length) : item.source).join('\n\n');
      const preview = el(copy ? 'textarea' : 'pre', code);
      if (copy) { preview.readOnly = true; preview.rows = 12; }
      box.append(preview);
      actions.append(action(copy ? 'Copy' : 'Run reviewed steps', async () => {
        check();
        if (copy) {
          try { await navigator.clipboard.writeText(code); tell('Code copied'); }
          catch { preview.focus(); preview.select(); throw new Error('Press Ctrl+C or Cmd+C to copy the selected source.'); }
        } else { requireIdle(); execute(new Set(picked.map(item => item.cell.id))); }
        box.close();
      }, 'cj-primary'));
    });
  }

  function compare(cell) {
    const runs = tracker.outputs.filter(item => item.id === cell.id).slice(-2);
    show('Before and after', box => {
      if (runs.length < 2) box.append(el('p', 'Run this step again to compare two results.'));
      const grid = el('div', '', 'cj-compare');
      for (const item of runs) {
        const column = el('div');
        column.append(el('h3', item.label), el('pre', item.text || (item.image ? 'Plot' : 'No text output')));
        if (item.image) {
          const image = el('img');
          image.alt = item.label + ' output';
          image.src = 'data:image/png;base64,' + item.image;
          column.append(image);
        }
        grid.append(column);
      }
      box.append(grid);
    });
  }

  function history(cell) {
    const current = cell.getSource();
    const versions = tracker.versions.filter(v => v.id === cell.id).reverse();
    show('Cell history', (box, _, action) => {
      box.append(el('p', 'Earlier source from this session. Restoring clears the current output.'));
      if (!versions.length) box.append(el('p', 'No earlier versions yet.'));
      for (const version of versions) {
        const item = el('details');
        item.append(el('summary', new Date(version.time).toLocaleTimeString() + ' · Before ' + version.reason),
          el('pre', version.source), action('Restore this version', () => {
            requireIdle();
            if (!model.cells.includes(cell) || cell.getSource() !== current) throw new Error('Cell changed. Reopen history.');
            tracker.edit('restore', () => replaceSource(cell, version.source));
            box.close();
          }));
        box.append(item);
      }
    });
  }

  async function syncSource(cell) {
    const ids = link?.groups.find(group => group.includes(cell.id));
    if (!ids) throw new Error('Open the original script from Files to link its cells.');
    const getParts = () => model.cells.filter(c => ids.includes(c.id)).map(c => {
      if (c.cell_type === 'markdown') throw new Error('Use a code cell to update the script.');
      return { id: c.id, source: c.getSource() };
    });
    const parts = getParts();
    const change = await api('command', { type: 'sourcePreview', parts });
    show('Review changes to ' + change.name, (box, actions, action) => {
      const numbers = ids.map(id => model.cells.findIndex(c => c.id === id) + 1);
      box.append(el('p', 'Only ' + (ids.length === 1 ? 'cell ' : 'cells ') + numbers.join(', ') +
        ' will update the original script. Other notebook edits stay in the notebook.'),
        el('p', '− Removed lines   ·   + Added lines'));
      const diff = el('pre', '', 'cj-diff');
      for (const line of diffLines(change.before, change.after, change.line)) {
        diff.append(el('span', line + '\n', line.startsWith('-') ? 'cj-minus' : line.startsWith('+') ? 'cj-plus' : ''));
      }
      box.append(diff);
      actions.append(action('Apply to source file', async () => {
        requireIdle();
        if (JSON.stringify(getParts()) !== JSON.stringify(parts)) throw new Error('The source cells changed. Preview again.');
        await api('command', { type: 'sourceApply', token: change.token });
        box.close();
        tell('Updated ' + change.name);
      }, 'cj-primary'));
    });
  }

  async function reviewScript() {
    const groups = link?.groups.filter(ids => ids.length) ?? [];
    if (!groups.length) throw new Error('No cells are linked. Open the script from Files to create a new linked notebook.');
    const entries = groups.map(ids => ids.map(id => model.cells.find(c => c.id === id)));
    if (entries.length === 1 && entries[0].every(Boolean)) return syncSource(entries[0][0]);
    show('Review changes to ' + link.name, (box, _, action) => {
      box.append(el('p', 'Choose the part of the script to review. You’ll see a diff before anything is written.'));
      const list = el('div', '', 'cj-regions');
      for (const cells of entries) {
        if (cells.some(c => !c || c.cell_type !== 'code')) {
          list.append(el('p', 'This section needs its original linked code cells.'));
          continue;
        }
        const label = (cells.length === 1 ? 'Cell ' : 'Cells ') + cells.map(c => model.cells.indexOf(c) + 1).join(', ');
        const row = action(label, async () => {
          await syncSource(cells[0]);
          box.close();
        });
        row.append(el('code', cells[0].getSource().trim().split('\n')[0].slice(0, 100) || '(empty)'));
        list.append(row);
      }
      box.append(list);
    });
  }

  function menu(cell) {
    const isCode = cell.cell_type === 'code';
    const failed = isCode && snapshot(cell).failed;
    show('Cell ' + (model.cells.indexOf(cell) + 1) + ' actions', (box, _, action) => {
      let group;
      const section = title => {
        group = el('div', '', 'cj-options');
        box.append(el('h3', title), group);
      };
      const option = (label, fn, cls) => group.append(action(label, async () => {
        await fn();
        box.close();
      }, cls));
      if (canChat() && hasProposal()) {
        box.append(el('p', 'Review or dismiss the current suggestion before asking Copilot for another change.'));
      } else if (canChat()) {
        section(failed ? 'Get help with this error' : 'Ask Copilot');
        const ask = (title, message, purpose = 'edit') => option(title, () => share(cell, false, { title, message, purpose }));
        ask(failed ? 'Explain error' : 'Explain this cell', 'Explain what this step does and why it produces this result.', 'discuss');
        if (isCode) {
          ask(failed ? 'Fix error' : 'Debug', 'Diagnose this step and propose a minimal correction. Explain why it works.');
          if (failed) ask('Suggest alternatives', 'Suggest alternatives for this failure and compare tradeoffs.', 'discuss');
          ask('Generate tests', 'Generate small tests for this code, including edge cases.', 'tests');
        }
        option('Split with AI…', () => share(cell, true));
      }
      section(isCode ? 'Run and review' : 'Review changes');
      if (isCode) {
        option('Run with dependencies…', () => steps(cell, false));
        option('Copy standalone code…', () => steps(cell, true));
        option('Compare outputs', () => compare(cell));
      }
      option('Cell history', () => history(cell));
      if (link?.groups.some(ids => ids.includes(cell.id))) {
        section('Original file · ' + link.name);
        option('Review source changes…', () => syncSource(cell));
        box.append(el('p', 'Saving this notebook leaves the original file unchanged. Review the diff to write back to it.'));
      }
      if (isCode) {
        const details = el('details');
        details.append(el('summary', 'Change language · ' + languageOf(cell.getSource())));
        const label = el('label', 'Cell language ');
        const language = el('select');
        for (const name of Object.keys(languages)) language.append(el('option', name));
        language.value = languageOf(cell.getSource());
        label.append(language);
        details.append(label, action('Set language', () => {
          requireIdle();
          const source = cell.getSource();
          const next = languages[language.value] + source.slice(languages[languageOf(source)].length);
          if (source !== next) tracker.edit('language change', () => replaceSource(cell, next));
          box.close();
        }), el('p', 'Changing language edits the first line and clears output. It does not translate your code. Node and PowerShell start fresh for each run.'));
        box.append(details);
      }
      section('Manage cell');
      if (isCode && cell.getOutputs().length) option('Clear output', () => {
        requireIdle();
        cell.setOutputs([]);
        cell.execution_count = null;
        tell('Output cleared. Code and variables are unchanged.');
      });
      option('Delete cell…', () => {
        requireIdle();
        const source = cell.getSource();
        const number = model.cells.indexOf(cell) + 1;
        show('Delete cell ' + number + '?', (confirm, actions, decide) => {
          actions.firstChild.textContent = 'Cancel';
          confirm.append(el('p', 'This removes the cell and its output from this notebook.'),
            el('pre', source || '(Empty cell)'));
          actions.append(decide('Delete cell', async () => {
            if (model.cells[number - 1] !== cell || source !== cell.getSource()) throw new Error('Cell changed. Review it again.');
            await deleteCell(cell);
            confirm.close();
          }, 'cj-danger'));
        });
      }, 'cj-danger');
    });
  }

  function selection(cells) {
    show('Talk about selected cells', (box, _, action) => {
      box.append(el('p', 'Selected cells ' + cells.map(c => model.cells.indexOf(c) + 1).join(', ') + '. Preview the code and output before sending.'));
      for (const [title, purpose, message] of [
        ['Discuss', 'discuss', 'Explain how these steps fit together.'],
        ['Combine', 'combine', 'Combine these cells while preserving behavior.'],
        ['Reorganize', 'reorganize', 'Reorganize these steps for clarity and preserve dependencies.'],
      ]) {
        box.append(action(title, () => { box.close(); share(cells[0], false, { title, purpose, message, cells }); }));
      }
    });
  }
  return { menu, selection, reviewScript, sync(value) { link = value; } };
}
