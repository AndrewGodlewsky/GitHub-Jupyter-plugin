const $ = selector => document.querySelector(selector);
const icons = {
  folder: 'M3 7V5h7l2 3h9v11H3z M3 11h18',
  download: 'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
  plus: 'M12 5v14M5 12h14',
  play: 'M6 4l13 8-13 8z',
  stop: 'M5 5h14v14H5z',
  reset: 'M4 10a8 8 0 1 1 2 8M4 4v6h6',
  plot: 'M3 3v18h18M6 15l5-6 4 3 6-8',
  spark: 'M10 3Q10 11 2 12Q10 13 10 21Q11 13 18 12Q11 11 10 3ZM19 2v6m-3-3h6',
  edit: 'M4 16 16 4l4 4L8 20H4zM13 7l4 4',
  clear: 'M4 13 14 3l7 7-10 10H9l-5-5zM8 9l7 7M9 20h12',
  trash: 'M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7',
};
function decorate(root) {
  for (const button of root.querySelectorAll('[data-icon]')) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    path.setAttribute('d', icons[button.dataset.icon]);
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    svg.append(path);
    button.prepend(svg);
  }
}
decorate(document);
decorate($('#cell').content);

const rows = new Map();
const dialog = $('dialog');
let state;
let trusted = false;
let queue = Promise.resolve();

function report(error) {
  $('#notice').textContent = error.message || String(error);
  $('#notice').hidden = false;
}
$('#notice').onclick = () => { $('#notice').hidden = true; };
function confirmAction(title, message, label, details = '') {
  $('dialog h2').textContent = title;
  $('dialog p').textContent = message;
  $('dialog pre').textContent = details;
  $('dialog pre').hidden = !details;
  $('#confirm').textContent = label;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => {
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'yes'), { once: true });
  });
}

async function post(action) {
  const response = await fetch('command', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
    body: JSON.stringify(action),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || 'Notebook request failed.');
  return data.result;
}

// Keep edits and runs ordered, including the blur event just before a button click.
function task(fn) {
  queue = queue.then(fn).catch(report);
  return queue;
}

async function flush() {
  for (const [id, row] of rows) {
    if (!row.dirty) continue;
    const source = row.input.value;
    await post({ type: 'edit', id, source, previous: row.saved });
    row.saved = source;
    row.dirty = source !== row.input.value;
  }
  if ($('#name').value.trim() !== state.name) {
    await post({ type: 'rename', name: $('#name').value });
  }
}

async function command(action) {
  await flush();
  const result = await post(action);
  await refresh();
  return result;
}

function add(cells, focus = true) {
  return task(async () => {
    const ids = await command({ type: 'add', cells });
    const row = rows.get(ids[0]);
    if (focus) row.input.focus();
    row.element.scrollIntoView({ block: 'nearest' });
  });
}

function selection() {
  return state.cells.filter(cell => rows.get(cell.id).check.checked);
}

function toolbar() {
  const count = selection().length;
  $('#run').disabled = !count || state.busy;
  $('#run').lastChild.textContent = count ? 'Run selected (' + count + ')' : 'Run selected';
  $('#restart').disabled = !state.busy && state.status === 'Offline';
  $('#stop').disabled = !state.busy || state.status === 'Stopping';
  $('#open').disabled = state.busy;
  $('#download').disabled = !state.cells.length;
}

function run(ids) {
  return task(async () => {
    if (state.busy) return;
    const cells = ids.map(id => ({ id, source: rows.get(id).input.value }));
    if (cells.some(cell => !cell.source.trim())) throw new Error('Enter Python code in each selected cell.');
    if (!trusted) {
      const ok = await confirmAction('Run Python on this computer?',
        'Only run code you have reviewed. It can read or change files and access the network. The first run may download Python and packages with uv. Working folder:',
        'Run locally', state.directory);
      if (!ok) return;
      trusted = true;
    }
    await command({ type: 'run', cells });
  });
}

function prose(element, source) {
  element.replaceChildren();
  for (const line of source.split('\n')) {
    const match = /^(#{1,3})\s+(.*)/.exec(line);
    const node = document.createElement(match ? 'h' + (match[1].length + 1) : 'div');
    const text = match ? match[2] : line.replace(/^[-*] /, '• ');
    for (const part of text.split(/(\*\*.+?\*\*|\x60[^\x60]+\x60)/g)) {
      if (part.startsWith('**') && part.endsWith('**') && part.length > 4) {
        const strong = document.createElement('strong');
        strong.textContent = part.slice(2, -2);
        node.append(strong);
      } else if (part.startsWith('\x60') && part.endsWith('\x60') && part.length > 2) {
        const code = document.createElement('code');
        code.textContent = part.slice(1, -1);
        node.append(code);
      } else node.append(part);
    }
    if (!text) node.append(document.createElement('br'));
    element.append(node);
  }
}

function outputs(element, items) {
  element.hidden = !items.length;
  element.replaceChildren();
  for (const item of items) {
    const mime = ['image/png', 'image/jpeg'].find(type => item.data?.[type]);
    if (mime) {
      const image = document.createElement('img');
      image.alt = item.data['text/plain'] || 'Cell output';
      image.src = 'data:' + mime + ';base64,' + item.data[mime];
      element.append(image);
    } else {
      const pre = document.createElement('pre');
      if (item.output_type === 'error' || item.name === 'stderr') pre.className = 'error';
      const text = item.text ?? item.traceback?.join('\n') ?? item.data?.['text/plain'] ?? '';
      pre.textContent = text.replace(/\x1b\[[0-9;]*m/g, '');
      element.append(pre);
    }
  }
}

function makeRow(cell) {
  const { id, kind } = cell;
  const element = $('#cell').content.firstElementChild.cloneNode(true);
  const find = selector => element.querySelector(selector);
  const input = find('textarea');
  const check = find('input');
  const markdown = kind === 'markdown';
  const row = { element, find, input, check, saved: cell.source, editing: markdown && !cell.source };
  check.hidden = find('.play').hidden = markdown;
  find('.toggle').hidden = !markdown;
  check.onchange = toolbar;
  input.placeholder = markdown ? 'Describe this step in Markdown…' : 'Write Python here…';
  input.oninput = () => {
    row.dirty = input.value !== row.saved;
    find('.outputs').hidden = row.dirty || !row.outputCount;
    find('.play').disabled = state.busy || !input.value.trim();
  };
  input.onblur = () => task(async () => {
    if (row.dirty) { await flush(); await refresh(); }
  });
  input.onkeydown = event => {
    if (event.key === 'Enter' && event.shiftKey) {
      event.preventDefault();
      if (markdown) find('.toggle').click();
      else run([id]);
    }
  };
  find('.play').onclick = () => run([id]);
  find('.toggle').onclick = () => task(async () => {
    await flush();
    row.editing = !row.editing;
    await refresh();
    if (row.editing) input.focus();
  });
  find('.prose').ondblclick = () => find('.toggle').click();
  find('.clear').onclick = () => task(() => command({ type: 'clear', id }));
  find('.delete').onclick = () => task(async () => {
    if (!input.value || await confirmAction('Delete cell?', 'This removes the source and its output. Variables stay in the kernel.', 'Delete')) {
      await command({ type: 'delete', id });
    }
  });
  find('.ask').onclick = () => task(async () => {
    if (await confirmAction('Share with Copilot?', 'Send this cell’s source and up to 4,000 characters of text output to the current chat for an explanation or fix. Check for secrets first.', 'Send to chat')) {
      await command({ type: 'ask', id });
      find('.ask').lastChild.textContent = 'Sent';
    }
  });
  $('#cells').append(element);
  rows.set(id, row);
  return row;
}

function renderCell(cell, index) {
  const row = rows.get(cell.id) || makeRow(cell);
  const { find, element, input, check } = row;
  const number = index + 1;
  const code = cell.kind === 'code';
  element.dataset.state = cell.state;
  check.setAttribute('aria-label', 'Select cell ' + number);
  find('.play').setAttribute('aria-label', 'Run cell ' + number);
  find('.delete').setAttribute('aria-label', 'Delete cell ' + number);
  input.setAttribute('aria-label', (code ? 'Python' : 'Markdown') + ' cell ' + number);
  if (!row.dirty && input.value !== cell.source) input.value = row.saved = cell.source;
  input.readOnly = state.busy;
  input.hidden = !code && !row.editing;
  find('.prose').hidden = !input.hidden;
  if (input.hidden) prose(find('.prose'), cell.source);
  find('.toggle').title = row.editing ? 'Preview Markdown' : 'Edit Markdown';
  find('.toggle').setAttribute('aria-label', find('.toggle').title);
  find('.number').textContent = code ? '[' + (cell.state === 'running' ? '*' : cell.count ?? ' ') + ']' : 'Text';
  find('.author').textContent = cell.author;
  find('.play').disabled = state.busy || !input.value.trim();
  find('.clear').hidden = !cell.outputs.length;
  find('.ask').hidden = !state.canAsk || !code;
  for (const button of element.querySelectorAll('.clear,.delete,.ask,.toggle')) button.disabled = state.busy;
  const duration = cell.elapsed === null ? '' : (cell.elapsed / 1000).toFixed(2) + 's';
  find('.timing').textContent = ({ draft: '', done: '✓ ' + duration, error: 'Error ' + duration,
    running: state.status + '…', stopped: 'Stopped', previous: 'Previous run' })[cell.state];
  if (row.dirty) find('.outputs').hidden = true;
  else if (cell.state === 'running' || row.lastState !== cell.state ||
      row.count !== cell.count || row.outputCount !== cell.outputs.length) {
    outputs(find('.outputs'), cell.outputs);
    row.lastState = cell.state;
    row.count = cell.count;
    row.outputCount = cell.outputs.length;
  }
}

async function refresh() {
  const response = await fetch('state');
  if (!response.ok) throw new Error('Notebook disconnected. Reopen the canvas.');
  state = await response.json();
  const ids = new Set(state.cells.map(cell => cell.id));
  for (const [id, row] of rows) if (!ids.has(id)) {
    row.element.remove();
    rows.delete(id);
  }
  if (document.activeElement !== $('#name')) $('#name').value = state.name;
  $('#kernel').dataset.status = state.status;
  $('#status').textContent = state.status === 'Offline' ? 'Not started' : state.status;
  $('#directory').title = $('#directory').textContent = state.directory;
  $('#summary').textContent = state.cells.length + (state.cells.length === 1 ? ' cell' : ' cells');
  $('#welcome').hidden = !!state.cells.length;
  $('#hint').hidden = !state.cells.length;
  state.cells.forEach(renderCell);
  toolbar();
}

const blank = () => add([{ kind: 'code', source: '' }]);
$('#code').onclick = $('#blank').onclick = blank;
$('#markdown').onclick = () => add([{ kind: 'markdown', source: '' }]);
$('#example').onclick = () => add([
  { kind: 'markdown', source: '## A week in focus\nRun the first Python cell to define the hours. Skip the average if you only want the chart.' },
  { kind: 'code', source: 'hours = [2, 5, 3, 8, 6]\nhours' },
  { kind: 'code', source: 'print(f"Daily average: {sum(hours) / len(hours):.1f} hours")' },
  { kind: 'code', source: 'import matplotlib.pyplot as plt\n\ndays = ["Mon", "Tue", "Wed", "Thu", "Fri"]\nfig, ax = plt.subplots(figsize=(6, 3))\nax.plot(days, hours, "o-", color="#db5825", linewidth=2.5)\nax.set(ylabel="Focus hours", ylim=(0, 10))\nax.grid(axis="y", alpha=0.25)\nplt.show()' },
], false);
$('#run').onclick = () => run(selection().map(cell => cell.id));
$('#stop').onclick = () => task(() => command({ type: 'interrupt' }));
$('#restart').onclick = () => task(async () => {
  if (await confirmAction('Reset kernel?', 'Stop running code and forget all variables. Existing outputs remain visible.', 'Reset')) {
    await command({ type: 'restart' });
    trusted = false;
  }
});
$('#name').onchange = () => task(async () => { await flush(); await refresh(); });
$('#download').onclick = () => task(async () => {
  await flush();
  const anchor = document.createElement('a');
  anchor.href = 'download';
  anchor.download = $('#name').value + '.ipynb';
  anchor.click();
});
$('#open').onclick = () => $('#file').click();
$('#file').onchange = () => task(async () => {
  const file = $('#file').files[0];
  $('#file').value = '';
  if (!file) return;
  if (file.size > 12000000) throw new Error('Choose a notebook under 12 MB.');
  const document = JSON.parse(await file.text());
  await flush();
  await refresh();
  if (!await confirmAction('Open ' + file.name + '?', 'Replace this notebook and reset Python. Only code and Markdown source will be imported. Save your work first.', 'Open notebook')) return;
  await command({ type: 'import', name: file.name.replace(/\.ipynb$/i, ''), document, revision: state.revision });
  trusted = false;
});

task(async () => {
  await refresh();
  const events = new EventSource('events');
  events.onmessage = event => task(async () => {
    if (Number(event.data) > state.revision) await refresh();
  });
  events.onerror = () => { $('#status').textContent = 'Reconnecting…'; };
  events.onopen = () => { $('#status').textContent = state.status === 'Offline' ? 'Not started' : state.status; };
});
