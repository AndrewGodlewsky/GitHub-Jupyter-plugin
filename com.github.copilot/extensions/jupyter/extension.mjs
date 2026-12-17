import { registerCanvas } from '../../../src/canvas.mjs';

// Desktop builds supply one of the two SDK package names.
const { createCanvas, joinSession } = await import('@github/copilot-sdk/extension').catch(error => {
  if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
  return import('@microsoft/copilot-sdk/extension');
});
const extension = await registerCanvas({ createCanvas, joinSession });
for (const signal of ['SIGINT', 'SIGTERM']) {
  process.once(signal, async () => {
    await extension.dispose();
    process.exit(0);
  });
}
