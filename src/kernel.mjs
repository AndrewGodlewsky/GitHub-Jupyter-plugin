import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { lstat, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./kernel.py', import.meta.url));
const local = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv');

export async function projectPython(root) {
  const env = join(root, '.venv');
  const binary = process.platform === 'win32' ? join(env, 'Scripts', 'python.exe') : join(env, 'bin', 'python');
  try {
    if ((await lstat(env)).isDirectory() && (await lstat(join(env, 'pyvenv.cfg'))).isFile() &&
        (await stat(binary)).isFile()) return binary;
  } catch { /* No usable project environment. */ }
}

export async function startJupyter({ directory, base, signal, onExit, record, interpreter, dark }) {
  signal.throwIfAborted();
  const home = await mkdtemp(join(tmpdir(), 'copilot-jupyter-'));
  const token = randomBytes(32).toString('hex');
  const env = {
    JUPYTER_NO_CONFIG: '1', JUPYTER_CONFIG_DIR: join(home, 'config'),
    JUPYTER_DATA_DIR: join(home, 'data'), JUPYTER_PATH: join(home, 'data'),
    JUPYTER_RUNTIME_DIR: join(home, 'runtime'), IPYTHONDIR: join(home, 'ipython'),
    JUPYTERLAB_SETTINGS_DIR: join(home, 'settings'), JUPYTERLAB_WORKSPACES_DIR: join(home, 'workspaces'),
  };
  for (const [key, value] of Object.entries(process.env)) {
    if (/^(path|home|userprofile|localappdata|appdata|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|lang|lc_all|xdg_cache_home|uv_cache_dir|ssl_cert_file|number_of_processors|systemdrive)$/i.test(key)) {
      env[key] = value;
    }
  }

  if (dark) {
    const settings = join(env.JUPYTERLAB_SETTINGS_DIR, '@jupyterlab', 'apputils-extension');
    await mkdir(settings, { recursive: true });
    await writeFile(join(settings, 'themes.jupyterlab-settings'), JSON.stringify({ theme: 'JupyterLab Dark' }));
  }
  const child = spawn(existsSync(local) ? local : 'uv',
    ['run', '--no-config', '--locked', '--script', script],
    { cwd: import.meta.dirname, env, windowsHide: true });
  // EOF is the shutdown signal, including when the desktop host terminates Node.
  const stop = () => child.stdin.end();
  const closed = new Promise(resolve => child.once('close', async () => {
    signal.removeEventListener('abort', stop);
    onExit();
    await rm(home, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
    resolve();
  }));
  const close = async () => { stop(); await closed; };
  const ready = Promise.withResolvers();
  const timeout = setTimeout(() => {
    record('timeout');
    ready.reject(new Error('Jupyter startup timed out. Check uv and your network, then retry.'));
  }, 180000);
  child.stderr.resume(); // Jupyter diagnostics can contain credentials and document paths.
  child.once('error', () => {
    record('missing');
    ready.reject(new Error('Install uv and restart Copilot Desktop.'));
  });
  child.stdin.on('error', () => ready.reject(new Error('Jupyter stopped during startup.')));
  child.once('close', () => ready.reject(new Error('Could not start Notebook 7. Check uv, network access and the working folder.')));
  createInterface({ input: child.stdout }).on('line', line => {
    try {
      const { port } = JSON.parse(line);
      if (Number.isInteger(port) && port > 0 && port < 65536) ready.resolve(port);
    } catch { /* Ignore non-protocol startup notices. */ }
  });
  child.stdin.write(JSON.stringify({ directory, base, token, interpreter }) + '\n');
  signal.addEventListener('abort', stop, { once: true });
  if (signal.aborted) stop();
  try {
    const port = await ready.promise;
    signal.throwIfAborted();
    return { port, token, close };
  } catch (error) {
    await close();
    throw error;
  } finally {
    clearTimeout(timeout);
  }
}
