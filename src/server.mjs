import { createServer, request } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { createSupport, info } from './support.mjs';
import { Drafts, listFolder, openDocument, resolveFolder, suggestedName } from './notebook.mjs';
import { projectPython, startJupyter } from './kernel.mjs';

const assets = new Map([
  ['', ['panel/index.html', 'text/html']],
  ['files.html', ['panel/index.html', 'text/html']],
  ['workspace.mjs', ['panel/workspace.mjs', 'text/javascript']],
  ['inspect.mjs', ['panel/inspect.mjs', 'text/javascript']],
  ['tools.mjs', ['panel/tools.mjs', 'text/javascript']],
  ['workspace.css', ['panel/workspace.css', 'text/css']],
  ['app.js', ['panel/app.js', 'text/javascript']],
  ['bridge.mjs', ['panel/bridge.mjs', 'text/javascript']],
  ['footer.mjs', ['panel/footer.mjs', 'text/javascript']],
  ['footer.css', ['panel/footer.css', 'text/css']],
  ['style.css', ['panel/style.css', 'text/css']],
  ['notebook.svg', ['assets/notebook.svg', 'image/svg+xml']],
]);

async function readCommand(req) {
  if (req.headers['content-type'] !== 'application/json' || req.headers['x-notebook'] !== '1') {
    throw new Error('Expected a notebook request.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 50_000_000) throw new Error('For files over 50 MB, open a notebook already in the working folder.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

// Keep the upstream Jupyter token out of the canvas. Never proxy to a target
// supplied by a request, or use browser credentials for Jupyter authentication.
function upstream(req, runtime) {
  const headers = { ...req.headers, authorization: 'token ' + runtime.token, 'accept-encoding': 'identity' };
  for (const key of ['cookie', 'forwarded', 'x-forwarded-for', 'x-forwarded-host', 'x-forwarded-proto']) delete headers[key];
  return request({ hostname: '127.0.0.1', port: runtime.port, method: req.method, path: req.url, headers });
}

function forward(req, res, runtime, prefix, record) {
  const proxy = upstream(req, runtime);
  proxy.on('error', () => { record('proxyError', 502); if (!res.headersSent) res.writeHead(502); res.end(); });
  res.on('close', () => proxy.destroy());
  proxy.on('response', response => {
    if (response.statusCode >= 500 || [401, 403].includes(response.statusCode)) record('proxyError', response.statusCode);
    const headers = { ...response.headers, 'referrer-policy': 'no-referrer', 'cache-control': 'no-store' };
    delete headers['set-cookie'];
    const page = req.url.startsWith(prefix + 'jupyter/notebooks/') &&
      response.statusCode === 200 && headers['content-type']?.startsWith('text/html');
    if (!page) {
      res.writeHead(response.statusCode, headers);
      response.pipe(res);
      return;
    }
    // Only the official notebook shell needs the bridge. Leave its JS bundles,
    // document data, output sanitizers and other Jupyter pages untouched.
    delete headers['content-length'];
    delete headers.etag;
    delete headers['x-frame-options'];
    headers['content-security-policy'] = (headers['content-security-policy'] || '')
      .replace(/frame-ancestors[^;]*;?/g, '').trim() || "base-uri 'self'";
    let html = '';
    response.setEncoding('utf8');
    response.on('data', chunk => { html += chunk; });
    response.on('end', () => {
      res.writeHead(200, headers);
      res.end(html.replace('</head>', '<link rel="stylesheet" href="' + prefix + 'footer.css">' +
        '<link rel="stylesheet" href="' + prefix + 'workspace.css">' +
        '<script type="module" src="' + prefix + 'bridge.mjs"></script></head>'));
    });
  });
  req.pipe(proxy);
}

export async function startServer({ directory, name, send, launch = startJupyter, settingsDirectory }) {
  const support = createSupport(settingsDirectory ??
    join(process.env.COPILOT_HOME || join(homedir(), '.copilot'), 'plugin-data', 'copilot-jupyter'));
  const { record } = support;
  const prefix = '/' + randomBytes(32).toString('hex') + '/';
  const base = prefix + 'jupyter/';
  const controller = new AbortController();
  const drafts = new Drafts();
  const sockets = new Set();
  let starting, runtime, path, active, splitId, interpreter, link, workingFolder = '';
  async function start(action) {
    if (path) return path;
    if (starting) return starting;
    starting = (async () => {
      const working = await resolveFolder(directory, action.folder);
      interpreter = action.projectPython === true ? await projectPython(directory) : undefined;
      if (action.projectPython && !interpreter) throw new Error('Project .venv is unavailable. Refresh and retry.');
      if (!runtime) {
        record('starting');
        try {
          runtime = await launch({ directory: working, interpreter, dark: action.dark === true, base, signal: controller.signal, record, onExit() {
            record('stopped');
            runtime = null;
            path = null;
          } });
          record('ready');
        } catch (error) { record('failed'); throw error; }
      }
      controller.signal.throwIfAborted();
      try {
        if (await resolveFolder(directory, action.folder) !== working) throw new Error('Folder changed. Refresh and retry.');
        splitId = action.mode === 'split' ? randomUUID() : undefined;
        link = undefined;
        active = await openDocument(working, { ...action, splitId }, drafts, value => { link = value; });
        workingFolder = action.folder ?? '';
      } catch (error) {
        record('fileError');
        // A retry may target another folder. Do not reuse a server rooted here.
        await runtime?.close();
        runtime = null;
        throw error;
      }
      record('document');
      path = base + 'notebooks/' + encodeURIComponent(active);
      return path;
    })();
    try { return await starting; } finally { starting = null; }
  }

  function allowed(req) {
    return req.headers.host === host && req.url.startsWith(prefix) &&
      (!req.headers.origin || req.headers.origin === origin) && req.headers['sec-fetch-site'] !== 'cross-site';
  }

  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    function json(value, code = 200) {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    }
    const landing = req.headers.host === host && req.url === prefix && req.method === 'GET';
    if (!landing && !allowed(req)) return json({ error: 'Not found' }, 404);
    if (runtime && req.url.startsWith(base)) return forward(req, res, runtime, prefix, record);
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'");
    const route = req.url.slice(prefix.length);
    try {
      if (req.method === 'POST' && route === 'command') {
        const action = await readCommand(req);
        if (action.type === 'settings') return json(await support.save(action.settings));
        if (action.type === 'clearLogs') { support.clear(); return json({ logs: support.logs() }); }
        if (action.type === 'event') {
          if (typeof action.event === 'string') record(action.event);
          return json({ ok: true });
        }
        if (action.type === 'start') return json({ path: await start(action) });
        if (!path) throw new Error('Open or create a notebook first.');
        if (link && action.type === 'sourcePreview') return json(await link.preview(action.parts));
        if (link && action.type === 'sourceApply') {
          await link.apply(action.token);
          return json({ ok: true });
        }
        if (action.type === 'leave') {
          if (action.path !== active || drafts.pending.length || drafts.focus?.proposal) {
            throw new Error('Finish reviewing pending changes before switching files.');
          }
          link = drafts.focus = splitId = active = path = undefined;
          await runtime?.close();
          runtime = null;
        } else if (action.type === 'review') {
          const target = drafts.focus && { ...drafts.focus };
          drafts.review(action);
          if (action.decision === 'apply' && !target?.fromFile) link?.remap(target);
        } else if (action.type === 'previewed' && action.cellId === splitId) {
          splitId = undefined;
        } else if (action.type === 'ack' && Array.isArray(action.ids)) {
          drafts.acknowledge(action.ids);
          record('drafts');
        } else if (action.type === 'rename' && typeof action.path === 'string' &&
            action.path.endsWith('.ipynb') && action.path.split('/').every(part => part && !part.startsWith('.'))) {
          active = action.path;
          path = base + 'notebooks/' + active.split('/').map(encodeURIComponent).join('/');
        } else if (action.type === 'ask' && send && typeof action.source === 'string' && typeof action.output === 'string') {
          if (action.source.length > 50000) throw new Error('Select a cell under 50,000 characters.');
          try {
            if (action.cellId !== undefined) await drafts.share(action, send);
            else await send(JSON.stringify({ source: action.source, output: action.output.slice(-4000) }));
          } catch (error) { record('shareError'); throw new Error(action.cellId ? error.message : 'Could not send to Copilot.'); }
        } else throw new Error('Unknown action.');
        return json({ ok: true });
      }
      if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      if (route === 'support') return json({ ...info, settings: await support.settings(), logs: support.logs() });
      if (route === 'logs') return json({ logs: support.logs() });
      if (route === 'state' || route.startsWith('state?')) {
        const folder = new URL(req.url, origin).searchParams.get('folder') ?? '';
        return json({ name: suggestedName(name), ...await listFolder(directory, folder), path, workingFolder, active,
          canAsk: Boolean(send), hasProjectPython: Boolean(await projectPython(directory)) });
      }
      if (route === 'drafts') return json({ cells: drafts.pending, canAsk: Boolean(send), path: active, workingFolder,
        focus: drafts.focus, splitId, sourceLink: link?.info, projectPython: Boolean(interpreter) });
      if (!assets.has(route)) return json({ error: 'Not found' }, 404);
      const [asset, mime] = assets.get(route);
      const data = await readFile(new URL('../' + asset, import.meta.url));
      res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
      res.end(data);
    } catch (error) {
      if (route === 'state' || route.startsWith('state?')) record('listError');
      json({ error: error.code ? 'Cannot access the notebook folder or file.' : error.message }, 400);
    }
  });

  server.on('upgrade', (req, socket, head) => {
    if (!runtime || !allowed(req) || req.headers.origin !== origin || !req.url.startsWith(base)) return socket.destroy();
    const proxy = upstream(req, runtime);
    socket.on('error', () => socket.destroy());
    socket.on('close', () => { sockets.delete(socket); proxy.destroy(); });
    sockets.add(socket);
    proxy.on('error', () => { record('socketError'); socket.destroy(); });
    proxy.on('response', response => { record('socketError', response.statusCode); response.resume(); socket.destroy(); });
    proxy.on('upgrade', (response, peer, rest) => {
      record('socket');
      peer.on('error', () => socket.destroy());
      peer.on('close', () => socket.destroy());
      socket.on('close', () => peer.destroy());
      const headers = ['HTTP/1.1 101 Switching Protocols'];
      for (const [key, value] of Object.entries(response.headers)) {
        if (key !== 'set-cookie') headers.push(key + ': ' + value);
      }
      socket.write(headers.join('\r\n') + '\r\n\r\n');
      if (rest.length) socket.write(rest);
      if (head.length) peer.write(head);
      peer.pipe(socket).pipe(peer);
    });
    proxy.end();
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const host = '127.0.0.1:' + server.address().port;
  const origin = 'http://' + host;
  return {
    url: origin + prefix, drafts,
    async close() {
      server.close();
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      controller.abort();
      await starting?.catch(() => {});
      await runtime?.close();
    },
  };
}
