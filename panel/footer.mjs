async function request(route, action) {
  const response = await fetch(new URL(route, import.meta.url), action ? {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Notebook': '1' },
    body: JSON.stringify(action),
  } : {});
  if (!response.ok) throw new Error('Plugin request failed.');
  return response.json();
}

export function mountFooter(doc, api = request, navigate = path => doc.defaultView.location.replace(path)) {
  const win = doc.defaultView;
  const notebook = doc.body.dataset.notebook === 'notebooks';
  const el = (tag, text, className) => {
    const node = doc.createElement(tag);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  };
  function button(text, click, className) {
    const node = el('button', text, className);
    node.type = 'button';
    node.onclick = click;
    return node;
  }
  function link(label, href) {
    const node = el('a', label);
    node.href = href;
    node.target = '_blank';
    node.rel = 'noopener noreferrer';
    return node;
  }

  const bar = el('nav');
  bar.id = 'cj-footer';
  bar.setAttribute('aria-label', 'Copilot Jupyter support');
  const dialog = el('dialog');
  dialog.id = 'cj-dialog';
  dialog.setAttribute('aria-labelledby', 'cj-title');
  const toast = el('div');
  toast.id = 'cj-toast';
  toast.setAttribute('role', 'status');
  doc.body.append(bar, dialog, toast);
  let panel, settings = { codeSize: 'default', showAsk: true, includeOutput: true };
  let logs = '', toastTimer;
  const post = action => api('command', action);
  function record(event) {
    return post({ type: 'event', event }).catch(() => {});
  }
  function tell(message) {
    toast.textContent = message;
    win.clearTimeout(toastTimer);
    toastTimer = win.setTimeout(() => { toast.textContent = ''; }, 4500);
  }
  const systemDark = win.matchMedia?.('(prefers-color-scheme: dark)');
  function applyTheme() {
    const theme = !settings.theme || settings.theme === 'system' ? (systemDark?.matches ? 'dark' : 'light') : settings.theme;
    doc.documentElement.style.colorScheme = theme;
    const commands = win.jupyterapp?.commands;
    if (!panel || !commands?.hasCommand?.('apputils:change-theme')) return;
    if (doc.body.dataset.jpThemeLight === String(theme === 'light')) return;
    commands.execute('apputils:change-theme', { theme: theme === 'dark' ? 'JupyterLab Dark' : 'JupyterLab Light' })
      .catch(() => tell('Could not change the editor theme. Try Classic Jupyter → Settings → Theme.'));
  }
  systemDark?.addEventListener('change', () => { if (settings.theme === 'system') applyTheme(); });
  function apply(next) {
    settings = next;
    applyTheme();
    doc.body.dataset.cjSize = next.codeSize;
    doc.body.classList.toggle('cj-hide-ask', !next.showAsk);
    panel?.update?.();
  }
  function open(title) {
    const heading = el('h2', title);
    heading.id = 'cj-title';
    const close = button('×', () => dialog.close(), 'cj-close');
    close.setAttribute('aria-label', 'Close');
    const head = el('div', '', 'cj-head');
    head.append(heading, close);
    dialog.replaceChildren(head);
    dialog.showModal();
  }
  function settingsDialog() {
    open('Settings');
    const size = el('select');
    for (const value of ['default', '14', '16', '18']) {
      const option = el('option', value === 'default' ? 'Jupyter default' : value + ' px');
      option.value = value;
      size.append(option);
    }
    size.value = settings.codeSize;
    const label = el('label', 'Notebook code size');
    label.append(size);
    dialog.append(label);
    const theme = el('select');
    const appearance = el('label', 'Theme');
    for (const [value, text] of [['system', 'Use device setting'], ['dark', 'Dark'], ['light', 'Light']]) {
      const option = el('option', text);
      option.value = value;
      theme.append(option);
    }
    theme.value = settings.theme ?? 'system';
    appearance.append(theme);
    dialog.append(appearance);
    function toggle(text, checked) {
      const control = el('input');
      control.type = 'checkbox';
      control.checked = checked;
      const line = el('label', text);
      line.append(control);
      dialog.append(line);
      return control;
    }
    const showAsk = toggle('Show Talk to AI on cells and in the toolbar', settings.showAsk);
    const includeOutput = toggle('Include text output by default when sharing with Copilot', settings.includeOutput);
    const status = el('p', 'Applies here and to future notebooks on this computer.');
    status.setAttribute('role', 'status');
    const actions = el('div', '', 'cj-actions');
    const save = button('Save settings', async () => {
      save.disabled = true;
      try {
        apply(await post({ type: 'settings', settings: {
          codeSize: size.value, showAsk: showAsk.checked, includeOutput: includeOutput.checked, theme: theme.value,
        } }));
        if (save.isConnected) dialog.close();
        tell('Settings saved');
      } catch {
        status.textContent = 'Could not save settings. Check Copilot folder permissions.';
        save.disabled = false;
      }
    }, 'cj-primary');
    actions.append(button('Cancel', () => dialog.close()), save);
    dialog.append(status, actions);
  }

  function showLogs() {
    open('Diagnostic logs');
    const status = el('p', 'Loading logs…');
    status.setAttribute('role', 'status');
    const text = el('textarea');
    text.setAttribute('aria-label', 'Diagnostic logs');
    text.readOnly = true;
    text.spellcheck = false;
    const actions = el('div', '', 'cj-actions');
    const copy = button('Copy logs', async () => {
      try {
        await win.navigator.clipboard.writeText(text.value);
        status.textContent = 'Logs copied.';
      } catch {
        text.focus();
        text.select();
        status.textContent = 'Logs selected. Press Ctrl+C or ⌘C to copy.';
      }
    }, 'cj-primary');
    const clear = button('Clear', () => load(true));
    const update = button('Refresh', () => load(false));
    async function load(reset) {
      clear.disabled = update.disabled = copy.disabled = true;
      try {
        const result = reset ? await post({ type: 'clearLogs' }) : await api('logs');
        logs = text.value = result.logs;
        status.textContent = reset ? 'Logs cleared.' : 'Latest events in this canvas. Times are in UTC.';
      } catch {
        text.value = logs + '\n' + new Date().toISOString() + '  Canvas server unreachable';
        status.textContent = 'Could not reach the server. Showing the last available diagnostics.';
      }
      text.scrollTop = text.scrollHeight;
      clear.disabled = update.disabled = copy.disabled = false;
    }
    actions.append(clear, update, copy);
    dialog.append(el('p', 'Only plugin events are recorded. Copy and review them before pasting into an issue. Nothing is sent automatically.'), text, status, actions);
    load(false);
  }

  async function refresh(confirmed = false) {
    if (refreshButton.disabled) return;
    const busy = () => ['busy', 'starting', 'restarting'].includes(panel?.sessionContext?.session?.kernel?.status);
    if (notebook && !panel) return tell('Wait for the notebook to finish connecting.');
    if (busy()) return tell('Wait for the kernel to finish before refreshing.');
    if (!notebook && doc.querySelector('#progress:not([hidden])')) return tell('Jupyter is starting.');
    refreshButton.disabled = true;
    try {
      if (notebook && !confirmed) {
        const dirty = panel.context.model.dirty;
        open(dirty ? 'Save before reloading?' : 'Reload notebook?');
        const actions = el('div', '', 'cj-actions');
        actions.append(button('Cancel', () => dialog.close()), button(dirty ? 'Save and reload' : 'Reload notebook', async () => {
          dialog.close();
          if (!dirty) return refresh(true);
          refreshButton.disabled = true;
          try {
            await panel.context.save();
            if (panel.context.model.dirty) throw new Error();
          } catch {
            record('saveError');
            return tell('Save did not complete. Your notebook is still open.');
          } finally { refreshButton.disabled = false; }
          await refresh(true);
        }, 'cj-primary'));
        if (dirty) dialog.append(el('p', 'Save unsaved edits to disk before reloading.'));
        dialog.append(el('p', 'Reloading clears checked cells, watches, cell history and the run timeline. Saved outputs stay in the notebook.'), actions);
        return;
      }
      const folder = doc.getElementById('files')?.dataset.folder;
      const state = await api(folder ? 'state?folder=' + encodeURIComponent(folder) : 'state');
      if (notebook) {
        if (panel.context.model.dirty || busy()) return tell('Notebook changed. Refresh again when ready.');
        if (!state.path || panel.isDisposed) return tell('The server stopped. Keep this page open and save a copy.');
        navigate(state.path);
      } else {
        if (doc.getElementById('files')?.dataset.folder !== folder) return;
        doc.dispatchEvent(new win.CustomEvent('cj-files', { detail: state.files }));
        tell('Files refreshed');
      }
      record('refresh');
    } catch {
      tell('Refresh failed. Open Show logs for diagnostics.');
    } finally { refreshButton.disabled = false; }
  }

  const refreshButton = button(notebook ? 'Reload notebook…' : 'Refresh files', () => refresh());
  if (notebook) refreshButton.setAttribute('aria-haspopup', 'dialog');
  const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const arrow = doc.createElementNS(svg.namespaceURI, 'path');
  arrow.setAttribute('d', 'M20 10a8 8 0 0 0-14-3l-3 3m0-6v6h6M4 14a8 8 0 0 0 14 3l3-3m0 6v-6h-6');
  svg.append(arrow);
  refreshButton.prepend(svg);
  const ready = api('support').then(info => {
    logs = info.logs;
    apply(info.settings);
    const version = button('v' + info.version, () => {
      open('Version notes');
      for (const release of info.releases) {
        const entry = el('section');
        entry.append(el('h3', 'v' + release.version), el('time', release.date), el('p', release.summary));
        dialog.append(entry);
      }
    });
    version.title = 'View version notes';
    const controls = [link('Copilot Jupyter', info.repository), version, refreshButton,
      button('Settings', settingsDialog), button('Show logs', showLogs), link('Feedback', info.repository + '/issues/new')];
    for (const control of controls) {
      if (control.tagName === 'BUTTON' && control !== refreshButton) control.setAttribute('aria-haspopup', 'dialog');
      bar.append(control);
    }
    const resize = () => {
      doc.documentElement.style.setProperty('--cj-height', bar.offsetHeight + 'px');
      win.jupyterapp?.shell?.update();
    };
    resize();
    if (win.ResizeObserver) new win.ResizeObserver(resize).observe(bar);
  }).catch(() => {
    bar.append(el('span', 'Support unavailable'), button('Show logs', showLogs), refreshButton);
  });

  doc.addEventListener('cj-import-error', () => record('importError'));
  win.addEventListener('error', () => record('clientError'));
  win.addEventListener('unhandledrejection', () => record('clientError'));
  return { ready, record, get settings() { return settings; },
    connect(value) { panel = value; applyTheme(); record('connected'); } };
}

export const footer = typeof document === 'undefined' || window.frameElement?.id === 'cj-project' ? null : mountFooter(document);
