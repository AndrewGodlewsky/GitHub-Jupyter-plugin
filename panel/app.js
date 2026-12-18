const get = id => document.getElementById(id);
const sidebar = window.frameElement?.id === 'cj-project' ? window.frameElement : null;
let busy = false;
let state;
let selection;
let draftName;
const inputName = () => get('name').value.trim().replace(/\.ipynb$/i, '');
const splitting = () => selection.mode === 'file' && !get('method').hidden && get('split').checked;
const projectPath = (folder, filename) => [folder, filename].filter(Boolean).join('/');
const isCurrent = name => sidebar && name && projectPath(state.folder, name) ===
  projectPath(state.workingFolder, sidebar.activeNotebook?.() ?? state.active);
const selectsFile = () => ['file', 'open', 'duplicate'].includes(selection.mode);

function availableName(name) {
  const taken = new Set(state.files.map(item => item.name.toLowerCase()));
  let candidate = name;
  for (let i = 1; i < 1000 && taken.has(candidate.toLowerCase() + '.ipynb'); i++) {
    candidate = name + ' (' + i + ')';
  }
  return candidate;
}

function describe() {
  const { mode, source } = selection;
  const split = splitting();
  const opening = mode === 'open';
  const name = inputName();
  const reserved = !name || /^[.]/.test(name) || /[<>:"/\\|?*\x00-\x1f]/.test(name) ||
    /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name);
  const problem = !opening && reserved ? 'Enter a name without folders, leading dots or reserved characters.' : '';
  get('name').setCustomValidity(problem);
  const filename = opening ? source : availableName(name) + '.ipynb';
  const exists = !opening && filename !== name + '.ipynb';
  const current = opening && isCurrent(source);
  get('environment').hidden = Boolean(current || !state.hasProjectPython);
  get('destination').textContent = problem || (current ? 'Already open. Your session will stay running.' :
    opening ? 'Edits autosave directly to this notebook.' :
    exists ? 'Name taken. To keep both files, the new notebook will be saved as' :
    mode === 'duplicate' ? 'Future edits autosave to the copy' : 'New notebook will be saved to');
  if (!problem) {
    const path = document.createElement('bdi');
    path.textContent = projectPath(state.folder, filename);
    path.title = state.directory;
    get('destination').append(path);
  }
  const existing = !problem && exists && mode === 'file' && state.files.find(item =>
    item.kind === 'notebook' && item.name.toLowerCase() === name.toLowerCase() + '.ipynb');
  get('existing').hidden = !existing;
  if (existing) {
    get('existing').textContent = 'Select existing ' + existing.name + ' instead';
    get('existing').onclick = () => choose('open', existing.name);
  }
  get('destination').classList.toggle('warning', Boolean(problem || exists));
  get('launch').textContent = current ? 'Back to notebook' : (split ? 'Create & preview for AI' : {
    new: 'Create notebook', open: 'Open notebook', copy: 'Create imported copy',
    file: 'Create notebook', example: 'Create example notebook', duplicate: 'Create and open copy',
  }[mode]) + (sidebar ? '…' : '');
  get('hint').textContent = {
    new: '', open: '', duplicate: isCurrent(source) ? 'Unsaved changes will be saved to the current notebook before copying it.' :
      'The original stays unchanged. The copy includes saved outputs and metadata.',
    copy: 'Copy this notebook into the current folder, including its saved outputs.',
    example: 'Run the first code cell to define hours. Then run the chart to see the result.',
    file: split ? 'For UTF-8 text up to 50,000 characters. A copy is saved locally even if you cancel sharing.' :
      (get('method').hidden ? get('local-hint').textContent : 'Your original file stays unchanged.'),
  }[mode];
  get('hint').hidden = !get('hint').textContent;
  get('launch').title = current ? 'Return to the open notebook' : opening ? 'Open ' + source : 'Create ' + filename;
}
function enable(enabled) {
  busy = !enabled;
  for (const element of document.querySelectorAll('main button,main input')) {
    element.disabled = busy || element.getAttribute('aria-disabled') === 'true';
  }
  get('up').disabled = busy || !state?.folder;
}

async function start() {
  if (busy) return;
  const { mode, source, file } = selection;
  const split = splitting();
  if (mode === 'open' && isCurrent(source)) return sidebar.closeFiles();
  const name = mode === 'open' ? source : availableName(inputName());
  enable(false);
  get('error').textContent = '';
  get('progress').hidden = false;
  get('progress').scrollIntoView?.({ block: 'nearest' });
  try {
    if (file?.size > 50_000_000) throw new Error('Open larger files directly from the working folder.');
    const action = { type: 'start', folder: state.folder, mode: split ? 'split' : mode, name, source,
      document: file && JSON.parse(await file.text()) };
    if (document.documentElement.style.colorScheme === 'dark') action.dark = true;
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
    get('error').scrollIntoView?.({ block: 'nearest' });
  }
}

async function showDrafts() {
  try {
    const { cells } = await (await fetch('drafts')).json();
    const text = cells.length
      ? cells.length + ' Copilot draft cell' + (cells.length === 1 ? '' : 's') + ' will be added to the notebook you choose.'
      : '';
    if (get('drafts').textContent !== text) get('drafts').textContent = text;
    setTimeout(showDrafts, 1500);
  } catch { get('error').textContent = 'Canvas disconnected. Reopen it in Copilot.'; }
}

function choose(mode, source = '', file) {
  selection = { mode, source, file };
  const idle = Boolean(sidebar && mode === 'new');
  document.body.classList.toggle('browsing', idle);
  get('new-notebook').hidden = !idle;
  get('error').textContent = '';
  get('selection').hidden = mode === 'new';
  get('selection').textContent = mode === 'example' ? 'A week in focus' : source;
  get('copy-option').hidden = !['open', 'duplicate'].includes(mode);
  get('duplicate').checked = mode === 'duplicate';
  get('label').textContent = mode === 'new' ? 'Notebook name' : 'New notebook name';
  get('label').hidden = get('name').parentElement.hidden = mode === 'open';
  const stem = source.replace(/\.[^.]+$/, '').replace(/^\.+/, '').replace(/[<>:"/\\|?*\x00-\x1f]/g, '-');
  get('name').value = mode === 'new' ? draftName ?? state.name : mode === 'open' ? source.slice(0, -6) :
    mode === 'duplicate' ? stem.slice(0, 105) + ' copy' : stem.slice(0, 110) || 'Untitled';
  get('name').readOnly = mode === 'open';
  get('reset').hidden = mode === 'new';
  get('welcome').hidden = mode !== 'new';
  get('local').checked = true;
  get('method').hidden = mode !== 'file' || !state.canAsk;
  const script = /\.(py|js|ts|sql|ps1)$/i.test(source);
  get('local-title').textContent = script ? 'Use original code' : 'Reference this file';
  get('local-hint').textContent = script ? 'Copy the script into editable cells. No AI sharing.' :
    /\.(csv|tsv)$/i.test(source) ? 'Add a cell to preview the first five rows when run.' :
    /\.(md|txt|json|jsonl|xml|log|ya?ml)$/i.test(source) ? 'Add a cell to preview up to 2,000 characters when run.' :
    'Add a cell to show the filename and size when run.';
  describe();
  document.querySelector('.workspace').scrollTop = 0;
  for (const row of get('files').querySelectorAll('[aria-pressed]')) {
    row.setAttribute('aria-pressed', selectsFile() && row.textContent === source);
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
      row.title = kind === 'link' ? 'Links and special files cannot be opened.' : 'Use Import .ipynb copy for hidden notebooks.';
    } else if (kind === 'folder') {
      row.setAttribute('aria-label', 'Open folder ' + name);
      row.onclick = () => browse(state.folder ? state.folder + '/' + name : name);
    } else {
      row.setAttribute('aria-pressed', selectsFile() && selection.source === name);
      if (kind === 'notebook' && isCurrent(name)) row.setAttribute('aria-current', 'true');
      row.onclick = () => {
        if (row.getAttribute('aria-pressed') !== 'true') choose(kind === 'notebook' ? 'open' : 'file', name);
        else get('launch').focus();
      };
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
    get('search').value = '';
    renderPath();
    choose('new');
    renderFiles();
    get('files').scrollTop = 0;
    get('retry').hidden = true;
  } catch (error) {
    get('error').textContent = error.message;
    if (!state) {
      busy = false;
      get('retry').hidden = get('retry').disabled = false;
    }
  } finally {
    if (state) enable(true);
  }
}

async function init() {
  if (sidebar) {
    document.body.classList.add('sidebar');
    const parent = sidebar.ownerDocument;
    const matchTheme = () => {
      const light = parent.body.dataset.jpThemeLight;
      document.documentElement.style.colorScheme = light ? (light === 'true' ? 'light' : 'dark') :
        parent.documentElement.style.colorScheme;
    };
    matchTheme();
    const themeObserver = new MutationObserver(matchTheme);
    themeObserver.observe(parent.body, { attributes: true, attributeFilter: ['data-jp-theme-light'] });
    window.addEventListener('pagehide', () => themeObserver.disconnect(), { once: true });
    get('close-files').hidden = false;
    get('close-files').onclick = () => sidebar.closeFiles();
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !get('search').value) sidebar.closeFiles();
    });
  }
  get('retry').onclick = async () => {
    await browse('');
    if (state && !sidebar) await showDrafts();
  };
  get('reload').onclick = async () => {
    const folder = state.folder;
    try {
      const result = await (await fetch(folder ? 'state?folder=' + encodeURIComponent(folder) : 'state')).json();
      if (result.error) throw new Error(result.error);
      if (folder !== state.folder || busy) return;
      state.active = result.active;
      document.dispatchEvent(new CustomEvent('cj-files', { detail: result.files }));
      get('count').textContent += ' · Updated';
    } catch (error) { get('error').textContent = error.message; }
  };
  get('local').onchange = get('split').onchange = describe;
  get('duplicate').onchange = () => {
    choose(get('duplicate').checked ? 'duplicate' : 'open', selection.source);
    if (get('duplicate').checked) get('name').select();
  };
  get('name').oninput = () => {
    if (selection.mode === 'new') draftName = get('name').value;
    get('error').textContent = '';
    describe();
  };
  get('name').onblur = () => { if (!get('name').readOnly) get('name').value = inputName(); };
  get('example').onclick = () => {
    choose('example', 'Focus hours.ipynb');
    get('launch').focus();
  };
  if (sidebar) get('reset').textContent = 'Cancel';
  get('reset').onclick = () => {
    choose('new');
    if (sidebar) get('new-notebook').focus();
    else get('name').select();
  };
  get('new-notebook').onclick = () => {
    document.body.classList.remove('browsing');
    get('new-notebook').hidden = true;
    get('reset').hidden = false;
    get('name').select();
  };
  get('new').onsubmit = event => {
    event.preventDefault();
    if (!document.body.classList.contains('browsing')) start();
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
    if (selectsFile() && !state.files.some(item =>
      item.name === selection.source && item.kind === (selection.mode === 'file' ? 'file' : 'notebook'))) {
      choose('new');
      get('error').textContent = 'The selected file is no longer available. Choose another file.';
    }
    renderFiles();
    describe();
  });
  await browse('');
  if (sidebar && state?.workingFolder) await browse(state.workingFolder);
  if (state && !sidebar) await showDrafts();
}

init().catch(error => { get('error').textContent = error.message; });
