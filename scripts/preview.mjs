import { startServer } from '../src/server.mjs';

const server = await startServer({ directory: process.cwd() });
console.log('Private notebook preview (Ctrl+C to close):', server.url);
for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => server.close());
