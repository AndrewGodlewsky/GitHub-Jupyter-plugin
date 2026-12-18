// Inspector traffic uses Jupyter comms, separate from code execution and cell output.
export function query(kernel, data) {
  if (!kernel?.createComm) return Promise.reject(new Error('Wait for the kernel to connect.'));
  return new Promise((resolve, reject) => {
    const comm = kernel.createComm('copilot_jupyter');
    const timer = setTimeout(() => {
      comm.dispose();
      reject(new Error('Inspector unavailable. Wait for an idle Copilot Jupyter kernel.'));
    }, 12000);
    comm.onMsg = msg => {
      clearTimeout(timer);
      const result = msg.content.data;
      if (result.error) reject(new Error(result.error));
      else resolve(result);
    };
    comm.onClose = () => {
      clearTimeout(timer);
      reject(new Error('Inspector unavailable for this kernel.'));
    };
    comm.open(data);
  });
}

export function prerequisites(graph, target) {
  const needed = new Set([target]);
  for (let i = target; i >= 0; i--) {
    if (needed.has(i)) for (const dependency of graph[i]) needed.add(dependency);
  }
  return [...needed].sort((a, b) => a - b);
}

export function snapshot(cell) {
  let text = '', image, failed = false;
  for (const output of cell.getOutputs?.() ?? []) {
    if (output.output_type === 'error') failed = true;
    const value = output.text ?? output.traceback?.join('\n') ?? output.data?.['text/plain'] ?? '';
    text = (text + (Array.isArray(value) ? value.join('') : value) + '\n').slice(-12000);
    const png = output.data?.['image/png'];
    if (typeof png === 'string' && png.length < 500000 && /^[\w+/=\s]+$/.test(png)) image = png;
  }
  return { text: text.replace(/\x1b\[[0-9;]*m/g, '').trim(), image, failed };
}

export function createTracker(model, changed) {
  const states = new Map(), timeline = [], versions = [], outputs = [];
  let sequence = 0;
  const state = cell => states.get(cell.id);
  function invalidate(index) {
    for (const cell of model.cells.slice(index)) {
      const info = state(cell);
      if (info?.ran || info?.saved) info.stale = true;
    }
  }
  function updateSource(cell, reason = 'Manual edit') {
    const info = state(cell);
    if (!info || info.source === cell.getSource()) return;
    const last = versions.at(-1);
    const now = Date.now();
    if (reason !== 'Manual edit' || last?.id !== cell.id || last.reason !== reason || now - last.time > 1200) {
      versions.push({ id: cell.id, source: info.source, time: now, reason });
      if (versions.length > 80) versions.shift();
    } else last.time = now;
    info.source = cell.getSource();
    invalidate(model.cells.indexOf(cell));
    changed();
  }
  let reason;
  function edit(label, fn) {
    reason = label;
    try { fn(); } finally { reason = undefined; }
  }
  let order = [];
  function sync() {
    const ids = model.cells.map(c => c.id);
    const first = order.findIndex((id, index) => ids[index] !== id);
    if (first >= 0) invalidate(first);
    order = ids;
    for (const [id, info] of states) {
      if (model.cells.includes(info.cell)) continue;
      info.cell.changed?.disconnect(info.listen);
      states.delete(id);
    }
    for (const cell of model.cells) {
      if (state(cell)) continue;
      const listen = () => {
        if (info.saved && !cell.getOutputs?.().length) {
          info.saved = info.stale = false;
          changed();
        }
        updateSource(cell, reason);
      };
      const info = { cell, listen, source: cell.getSource(), saved: Boolean(cell.getOutputs?.().length) };
      states.set(cell.id, info);
      cell.changed?.connect(listen);
      if (info.saved) capture(cell, 'Saved');
    }
  }
  function capture(cell, label) {
    const item = { ...snapshot(cell), id: cell.id, label };
    outputs.push(item);
    if (outputs.length > 32) outputs.shift();
    return item;
  }
  function event(cell, status, duration) {
    timeline.unshift({ id: cell.id, number: model.cells.indexOf(cell) + 1, status, duration, time: Date.now(), sequence: ++sequence });
    if (timeline.length > 150) timeline.pop();
  }
  function begin(cell) {
    const info = state(cell);
    if (!info || info.start != null) return;
    info.start = performance.now();
    info.reviewed = cell.getSource();
    changed();
  }
  function finish(cell, ok) {
    const info = state(cell);
    if (info?.start == null) return;
    const duration = Math.round(performance.now() - info.start);
    delete info.start;
    invalidate(model.cells.indexOf(cell) + 1);
    const result = capture(cell, 'Run ' + (sequence + 1));
    info.failed = !ok || result.failed;
    info.ran = true;
    info.saved = false;
    info.stale = info.reviewed !== cell.getSource();
    info.duration = duration;
    event(cell, info.failed ? 'Failed' : 'Completed', duration);
    changed();
  }
  sync();
  return { state, sync, edit, timeline, versions, outputs, begin, finish,
    skipped(cell) { event(cell, 'Skipped'); changed(); },
    reset() {
      invalidate(0);
      for (const info of states.values()) delete info.start;
      changed();
    },
    dispose() {
      for (const info of states.values()) info.cell.changed?.disconnect(info.listen);
      states.clear();
    } };
}

export function inspector({ panel, tracker, el, button, share, layout, tell, canChat, inspectButton }) {
  const book = panel.content;
  const model = book.model.sharedModel;
  const drawer = el('aside');
  drawer.id = 'cj-inspector';
  drawer.setAttribute('aria-label', 'Notebook inspector');
  drawer.hidden = true;
  const tabs = el('div', '', 'cj-tabs');
  const content = el('div', '', 'cj-inside');
  const results = el('div');
  const watches = new Set();
  const field = el('input');
  field.placeholder = "items[0] or len(items)";
  field.maxLength = 120;
  field.setAttribute('aria-label', 'Watch expression');
  let tab = 'Variables', current, previous, kernel, pending = false, again = false, disposed = false;
  const requests = new Map();
  function show(value) {
    drawer.hidden = !value;
    inspectButton.setAttribute('aria-expanded', String(value));
    document.body.classList.toggle('cj-inspecting', value);
    layout();
    if (value) {
      switchTo(tab);
      tabs.querySelector('[aria-pressed="true"]')?.focus();
    }
  }
  function entry(item, pinned = false) {
    const row = el('details', '', 'cj-variable');
    const old = previous?.find(x => x.name === item.name);
    const changed = old && JSON.stringify(item) !== JSON.stringify(old);
    const label = el('summary', item.name + ' · ' + item.type);
    label.append(el('code', item.value));
    if (changed) label.append(el('small', 'Previously ' + old.value));
    else if (previous && !old) label.append(el('small', 'New'));
    row.append(label);
    const parts = [item.name + ' = ' + item.value];
    for (const child of item.children ?? []) {
      const line = child.name + ' · ' + child.type + '  ' + child.value;
      row.append(el('pre', line));
      parts.push(line);
    }
    if (item.table) { row.append(el('pre', item.table)); parts.push(item.table); }
    if (pinned) row.append(button('Remove', () => { watches.delete(item.name); refresh(); }));
    else row.append(button('Watch', () => pin(item.name)));
    if (canChat() && book.activeCell) row.append(button('Ask about value', () => {
      const text = parts.join('\n');
      share({ id: 'value', cell_type: 'markdown', getSource: () => text }, false,
        { title: 'Discuss variable', purpose: 'discuss', message: 'Explain this value and any likely issues.' });
    }, 'cj-talk'));
    return row;
  }
  function render() {
    const expanded = new Set([...results.querySelectorAll('details[open]')].map(row => row.dataset.key));
    results.replaceChildren();
    if (tab === 'Timeline') {
      if (tracker.timeline.length) results.append(button('Clear timeline', () => { tracker.timeline.length = 0; render(); }));
      for (const item of tracker.timeline) {
        const row = el('div', '', 'cj-event');
        row.append(el('strong', '#' + item.sequence + ' · Cell ' + item.number + ' · ' + item.status),
          el('small', new Date(item.time).toLocaleTimeString() + (item.duration == null ? '' : ' · ' + item.duration + ' ms')));
        results.append(row);
      }
      if (!tracker.timeline.length) results.append(el('p', 'Run a cell to see its timing here.'));
    } else if (current) {
      if (current.watches.length) results.append(el('h3', 'Watches'));
      function append(item, pinned) {
        const row = entry(item, pinned);
        row.dataset.key = (pinned ? 'watch-' : 'variable-') + item.name;
        row.open = expanded.has(row.dataset.key);
        results.append(row);
      }
      for (const item of current.watches) append(item, true);
      results.append(el('h3', 'Variables · ' + current.total));
      for (const item of current.variables) append(item, false);
      for (const item of previous ?? []) {
        if (![...current.variables, ...current.watches].some(v => v.name === item.name)) results.append(el('small', item.name + ' · Removed'));
      }
      if (!current.total) results.append(el('p', 'Run a Python cell to inspect its variables.'));
      if (current.total > 100) results.append(el('p', 'Showing the first 100. Pin a name to watch it.'));
    } else results.append(el('p', 'Waiting for Python…'));
  }
  async function refresh() {
    if (disposed || !kernel || (drawer.hidden && !watches.size)) return;
    if (pending) { again = true; return; }
    pending = true;
    const session = kernel;
    try {
      const next = await query(kernel, { op: 'inspect', watches: [...watches] });
      if (kernel !== session || disposed) return;
      previous = current && [...current.variables, ...current.watches];
      current = next;
      if (tab === 'Variables') render();
    } catch (error) {
      if (tab === 'Variables') results.replaceChildren(el('p', error.message));
    } finally {
      pending = false;
      if (again) { again = false; refresh(); }
    }
  }
  function pin(name) {
    if (!name.trim()) return;
    if (watches.size >= 20) return tell('Remove a watch first. The limit is 20.');
    watches.add(name.trim());
    field.value = '';
    refresh();
  }
  function switchTo(name) {
    tab = name;
    for (const node of tabs.querySelectorAll('.cj-tab')) node.setAttribute('aria-pressed', String(node.textContent === name));
    content.replaceChildren();
    if (tab === 'Variables') {
      const line = el('div', '', 'cj-pin');
      line.append(field, button('Pin', () => pin(field.value)), button('↻', refresh, '', 'Refresh variables'));
      content.append(el('strong', 'Watch a value'), line, el('small', 'Try a name, items[0] or len(items). Updates after each run.'));
      refresh();
    }
    content.append(results);
    render();
  }
  field.onkeydown = event => { if (event.key === 'Enter') pin(field.value); };
  const close = () => { show(false); inspectButton.focus(); };
  drawer.onkeydown = event => {
    if (event.key === 'Escape') { event.stopPropagation(); close(); }
  };
  tabs.append(button('Variables', () => switchTo('Variables'), 'cj-tab'), button('Timeline', () => switchTo('Timeline'), 'cj-tab'),
    button('Close', close, '', 'Close inspector'));
  drawer.append(tabs, content);
  document.body.append(drawer);

  function message(_, { msg, direction }) {
    if (direction === 'send' && msg.header.msg_type === 'execute_request' && !msg.content.silent) {
      const cell = model.cells.find(c => c.id === msg.metadata?.cellId);
      if (cell) {
        requests.set(msg.header.msg_id, cell);
        tracker.begin(cell);
      }
    }
    if (direction === 'recv' && msg.header.msg_type === 'execute_reply') {
      const id = msg.parent_header.msg_id;
      const cell = requests.get(id);
      requests.delete(id);
      if (cell) setTimeout(() => {
        if (!disposed) tracker.finish(cell, msg.content.status === 'ok');
      }, 0);
      refresh();
    }
  }
  function connect() {
    const next = panel.sessionContext.session?.kernel;
    if (kernel === next) return;
    kernel?.anyMessage?.disconnect(message);
    if (kernel) reset();
    kernel = next;
    kernel?.anyMessage?.connect(message);
    refresh();
  }
  function reset() {
    current = previous = undefined;
    requests.clear();
    tracker.reset();
    render();
  }
  const status = (_, value) => {
    if (['restarting', 'autorestarting', 'dead'].includes(value)) reset();
  };
  panel.sessionContext.kernelChanged?.connect(connect);
  panel.sessionContext.statusChanged?.connect(status);
  connect();
  return {
    close() { if (!drawer.hidden) show(false); },
    toggle() { show(drawer.hidden); },
    update() { if (!drawer.hidden && tab === 'Timeline') render(); },
    dispose() {
      disposed = true;
      kernel?.anyMessage?.disconnect(message);
      panel.sessionContext.kernelChanged?.disconnect(connect);
      panel.sessionContext.statusChanged?.disconnect(status);
      document.body.classList.remove('cj-inspecting');
      drawer.remove();
    },
  };
}
