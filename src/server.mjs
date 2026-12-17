import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { Notebook, exportNotebook } from './notebook.mjs';

const assets = new Map([
  ['', ['panel/index.html', 'text/html']],
  ['app.js', ['panel/app.js', 'text/javascript']],
  ['style.css', ['panel/style.css', 'text/css']],
  ['notebook.svg', ['assets/notebook.svg', 'image/svg+xml']],
]);

async function readCommand(request) {
  if (request.headers['content-type'] !== 'application/json' || request.headers['x-notebook'] !== '1') {
    throw new Error('Expected a notebook request.');
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 12_000_000) throw new Error('Request exceeds 12 MB.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function startServer(options) {
  const prefix = '/' + randomBytes(32).toString('hex') + '/';
  const streams = new Set();
  let timer;
  const book = new Notebook({ ...options, notify() {
    timer ??= setTimeout(() => {
      timer = null;
      for (const stream of streams) stream.write('data: ' + book.revision + '\n\n');
    }, 100);
  } });
  const server = createServer(async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'");
    function json(value, code = 200) {
      res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify(value));
    }
    if (req.headers.host !== host || !req.url.startsWith(prefix)) return json({ error: 'Not found' }, 404);
    const route = req.url.slice(prefix.length);
    if (route || req.method !== 'GET') {
      if ((req.headers.origin && req.headers.origin !== origin) || req.headers['sec-fetch-site'] === 'cross-site') {
        return json({ error: 'Cross-origin request' }, 403);
      }
    }
    try {
      if (req.method === 'POST' && route === 'command') {
        const result = await book.command(await readCommand(req));
        return json({ result, revision: book.revision });
      }
      if (req.method !== 'GET') return json({ error: 'Method not allowed' }, 405);
      if (route === 'state') return json(book.snapshot());
      if (route === 'events') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        streams.add(res);
        res.on('close', () => streams.delete(res));
        res.write('data: ' + book.revision + '\n\n');
        return;
      }
      if (route === 'download') {
        const filename = book.name.replace(/[^a-zA-Z0-9_ .-]/g, '_');
        res.setHeader('Content-Disposition', 'attachment; filename="' + filename + '.ipynb"');
        return json(exportNotebook(book));
      }
      if (!assets.has(route)) return json({ error: 'Not found' }, 404);
      const [path, mime] = assets.get(route);
      const data = await readFile(new URL('../' + path, import.meta.url));
      res.writeHead(200, { 'Content-Type': mime + '; charset=utf-8' });
      res.end(data);
    } catch (error) {
      json({ error: error.message }, 400);
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const host = '127.0.0.1:' + server.address().port;
  const origin = 'http://' + host;
  return {
    url: origin + prefix, book,
    async close() {
      server.close();
      server.closeAllConnections();
      await book.close();
      clearTimeout(timer);
    },
  };
}
