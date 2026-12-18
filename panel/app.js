const get = id => document.getElementById(id);
const sidebar = window.frameElement?.id === 'cj-project' ? window.frameElement : null;
let busy = false;
let state;
let selection;
function enable(enabled) {
  busy = !enabled;
  for (const element of document.querySelectorAll('main button,main input')) {
    element.disabled = busy || element.getAttribute('aria-disabled') === 'true';
  }
  get('up').disabled = busy || !state?.folder;
}

async function start(split = false) {
  if (busy) return;
  const { mode, source, file } = selection;
  const name = mode === 'open' ? source : get('name').value.trim();
  enable(false);
  get('error').textContent = '';
  get('progress').hidden = false;
  try {
    if (file?.size > 50_000_000) throw new Error('Open larger files directly from the working folder.');
    const action = { type: 'start', folder: state.folder, mode: split ? 'split' : mode, name, source,
      document: file && JSON.parse(await file.text()) };
    if (get('venv').checked) action.projectPython = true;
    if (sidebar) {
      await sidebar.switchNotebook(action);
      get('progress').hidden = true;
      enable(true);
      return;
    }
    const response = await fetch('command', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
      body: JSON.stringify(action),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    location.replace(data.path);
  } catch (error) {
    if (mode === 'copy') document.dispatchEvent(new CustomEvent('cj-import-error'));
    get('error').textContent = error instanceof SyntaxError ? 'Choose a valid .ipynb file.' : error.message;
    get('progress').hidden = true;
    enable(true);
  }
}

async function showDrafts() {
  try {
    const { cells } = await (await fetch('drafts')).json();
    get('drafts').textContent = cells.length
      ? cells.length + ' Copilot draft cell' + (cells.length === 1 ? '' : 's') + ' will be added to the notebook you choose.'
      : 'Use /notebook in chat to request cells. You decide what runs.';
    setTimeout(showDrafts, 1500);
  } catch { get('error').textContent = 'Canvas disconnected. Reopen it in Copilot.'; }
}

function choose(mode, source = '', file) {
  selection = { mode, source, file };
  get('error').textContent = '';
  get('selection').hidden = mode !== 'file';
  get('selection').textContent = mode === 'file' ? source : '';
  get('label').textContent = { new: 'New notebook', open: 'Open existing notebook',
    copy: 'Import a copy', file: 'New notebook for this file' }[mode];
  const stem = source.replace(/\.[^.]+$/, '').replace(/^\.+/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
  get('name').value = mode === 'new' ? state.name : mode === 'open' ? source.slice(0, -6) : stem.slice(0, 110) || 'Untitled';
  get('name').readOnly = mode === 'open';
  get('reset').hidden = mode === 'new';
  get('welcome').hidden = mode !== 'new';
  get('split').hidden = get('split-hint').hidden = mode !== 'file' || !state.canAsk;
  get('hint').textContent = {
    new: 'Choose a file to work with it, or start a blank notebook here.',
    example: 'Start Jupyter to open the example. Run the first code cell, then try the chart.',
    open: 'Jupyter will save edits to this notebook in place.',
    copy: 'A copy will be saved in this folder. The original stays unchanged.',
    file: /\.(py|js|ts|sql|ps1)$/i.test(source)
      ? 'Copy this script into editable cells beside the original. Review the code before running it.'
      : 'Create a notebook beside this file with a starter cell that references it. The original stays unchanged.',
  }[mode];
  for (const row of get('files').querySelectorAll('[aria-pressed]')) {
    row.setAttribute('aria-pressed', mode !== 'copy' && row.textContent === source);
  }
}

const icons = {
  folder: 'M2 5V3h6l2 2h8v12H2Z M2 8h16',
  notebook: 'M5 2h12v16H5Z M2 6h5M2 10h5M2 14h5M10 6h4',
  file: 'M4 2h8l4 4v12H4Z M12 2v5h4M7 11h6M7 14h4',
  link: 'M8 7l3-3a4 4 0 0 1 6 6l-3 3M12 13l-3 3a4 4 0 0 1-6-6l3-3M7 13l6-6',
};

function renderFiles() {
  const list = get('files');
  const filter = get('search').value.toLowerCase();
  const rows = document.createDocumentFragment();
  let count = 0;
  for (const { name, kind } of state.files) {
    if (!name.toLowerCase().includes(filter)) continue;
    const row = document.createElement('button');
    row.type = 'button';
    row.dataset.kind = kind;
    row.title = name;
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(icon.namespaceURI, 'path');
    path.setAttribute('d', icons[kind]);
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    icon.append(path);
    const label = document.createElement('span');
    label.textContent = name;
    row.append(icon, label);
    if (kind === 'link' || (kind === 'notebook' && name.startsWith('.'))) {
      row.disabled = true;
      row.setAttribute('aria-disabled', 'true');
      row.title = kind === 'link' ? 'Links and special files cannot be opened.' : 'Use Import a copy for hidden notebooks.';
    } else if (kind === 'folder') {
      row.setAttribute('aria-label', 'Open folder ' + name);
      row.onclick = () => browse(state.folder ? state.folder + '/' + name : name);
    } else {
      row.setAttribute('aria-pressed', selection.mode !== 'copy' && selection.source === name);
      row.onclick = () => choose(kind === 'notebook' ? 'open' : 'file', name);
    }
    rows.append(row);
    count++;
  }
  if (!count) {
    const empty = document.createElement('p');
    empty.textContent = filter ? 'No matching files or folders.' : 'This folder is empty.';
    rows.append(empty);
  }
  list.replaceChildren(rows);
  get('count').textContent = (filter ? count + ' of ' : '') + state.files.length + (state.files.length === 1 ? ' item' : ' items');
}

function renderPath() {
  const parts = state.folder ? state.folder.split('/') : [];
  const crumbs = get('crumbs');
  crumbs.replaceChildren();
  [state.root, ...parts].forEach((name, index) => {
    if (index) {
      const separator = document.createElement('span');
      separator.textContent = '/';
      crumbs.append(separator);
    }
    const button = document.createElement('button');
    button.textContent = button.title = name;
    if (index === parts.length) button.setAttribute('aria-current', 'page');
    button.onclick = () => browse(parts.slice(0, index).join('/'));
    crumbs.append(button);
  });
  get('up').onclick = () => browse(parts.slice(0, -1).join('/'));
  get('directory').textContent = state.directory;
  get('files').dataset.folder = state.folder;
}

async function browse(folder) {
  if (busy || folder === state?.folder) return;
  enable(false);
  try {
    const next = await (await fetch(folder ? 'state?folder=' + encodeURIComponent(folder) : 'state')).json();
    if (next.error) throw new Error(next.error);
    if (next.path && !sidebar) return location.replace(next.path);
    state = next;
    get('environment').hidden = !next.hasProjectPython;
    get('search').value = '';
    renderPath();
    choose('new');
    renderFiles();
    get('files').scrollTop = 0;
  } catch (error) {
    get('error').textContent = error.message;
  } finally {
    if (state) enable(true);
  }
}

async function init() {
  if (sidebar) {
    document.body.classList.add('sidebar');
    document.querySelector('#new button').textContent = 'Save & switch…';
  }
  get('split').onclick = () => { if (get('new').reportValidity()) start(true); };
  get('example').onclick = () => {
    choose('example', 'Focus hours.ipynb');
    get('label').textContent = 'Plotting example';
    document.querySelector('#new button').focus();
  };
  get('reset').onclick = () => choose('new');
  get('new').onsubmit = event => {
    event.preventDefault();
    start();
  };
  get('import').onclick = () => get('file').click();
  get('file').onchange = event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) choose('copy', file.name, file);
  };
  get('search').oninput = renderFiles;
  document.addEventListener('cj-files', event => {
    if (busy || !state) return;
    state.files = event.detail;
    if (['file', 'open'].includes(selection.mode) && !state.files.some(item =>
      item.name === selection.source && item.kind === (selection.mode === 'open' ? 'notebook' : 'file'))) {
      choose('new');
      get('error').textContent = 'The selected file is no longer available. Choose another file.';
    }
    renderFiles();
  });
  await browse('');
  if (sidebar && state?.workingFolder) await browse(state.workingFolder);
  if (state && !sidebar) await showDrafts();
}

init().catch(error => { get('error').textContent = error.message; });
