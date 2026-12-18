const get = id => document.getElementById(id);
let busy = false;
function enable(enabled) {
  for (const element of document.querySelectorAll('main button,main input')) element.disabled = !enabled;
}

async function start(mode, name, file) {
  if (busy) return;
  busy = true;
  enable(false);
  get('error').textContent = '';
  get('progress').hidden = false;
  try {
    if (file?.size > 50_000_000) throw new Error('Open larger files directly from the working folder.');
    const response = await fetch('command', {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
      body: JSON.stringify({ type: 'start', mode, name, document: file && JSON.parse(await file.text()) }),
    });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error);
    location.replace(data.path);
  } catch (error) {
    if (mode === 'copy') document.dispatchEvent(new CustomEvent('cj-import-error'));
    get('error').textContent = error instanceof SyntaxError ? 'Choose a valid .ipynb file.' : error.message;
    get('progress').hidden = true;
    busy = false;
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

async function init() {
  const state = await (await fetch('state')).json();
  if (state.error) throw new Error(state.error);
  if (state.path) return location.replace(state.path);
  get('directory').textContent = state.directory;
  let selection;
  function choose(mode, name, file) {
    selection = { mode, name, file };
    get('label').textContent = { new: 'New notebook', open: 'Open existing notebook', copy: 'Import a copy' }[mode];
    get('name').value = name.replace(/\.ipynb$/i, '');
    get('name').readOnly = mode !== 'new';
    get('reset').hidden = mode === 'new';
    if (mode !== 'new') document.querySelector('#new button').focus();
  }
  get('reset').onclick = () => choose('new', state.name);
  choose('new', state.name);
  get('new').onsubmit = event => {
    event.preventDefault();
    start(selection.mode, selection.mode === 'new' ? get('name').value.trim() : selection.name, selection.file);
  };
  get('import').onclick = () => get('file').click();
  get('file').onchange = event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (file) choose('copy', file.name, file);
  };
  function renderFiles(files) {
    get('files').replaceChildren();
    for (const name of files) {
      const button = document.createElement('button');
      button.textContent = name;
      button.onclick = () => choose('open', name);
      get('files').append(button);
    }
    if (!files.length) {
      const empty = document.createElement('p');
      empty.textContent = 'No notebooks in this folder yet.';
      get('files').append(empty);
    }
  }
  renderFiles(state.files);
  document.addEventListener('cj-files', event => {
    if (!busy) renderFiles(event.detail);
  });
  enable(true);
  await showDrafts();
}

init().catch(error => { get('error').textContent = error.message; });
