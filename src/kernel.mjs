import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./kernel.py', import.meta.url));
const local = join(homedir(), '.local', 'bin', process.platform === 'win32' ? 'uv.exe' : 'uv');

export class Kernel {
  #child;
  #pending;
  #ready = false;
  #exit;

  constructor(directory, onExit) {
    const env = {};
    for (const [key, value] of Object.entries(process.env)) {
      if (/^(path|home|userprofile|localappdata|appdata|systemroot|windir|comspec|pathext|temp|tmp|tmpdir|lang|lc_all|xdg_cache_home|uv_cache_dir|ssl_cert_file|number_of_processors|systemdrive)$/i.test(key)) {
        env[key] = value;
      }
    }
    const child = this.#child = spawn(existsSync(local) ? local : 'uv',
      ['run', '--no-config', '--locked', '--script', script, directory],
      { cwd: import.meta.dirname, env, windowsHide: true });
    let diagnostics = '';
    child.stderr.setEncoding('utf8').on('data', text => { diagnostics = (diagnostics + text).slice(-1200); });
    const fail = error => {
      this.#pending?.reject(error);
      this.#pending = null;
    };
    child.stdin.on('error', fail);
    child.once('error', error => fail(error.code === 'ENOENT'
      ? new Error('Install uv and restart Copilot Desktop to run Python cells.') : error));
    this.#exit = new Promise(resolve => child.once('close', () => {
      fail(new Error('Python stopped. ' + diagnostics.trim()));
      onExit();
      resolve();
    }));
    createInterface({ input: child.stdout }).on('line', line => {
      try {
        const event = JSON.parse(line);
        if (event.fatal) throw new Error(event.fatal);
        if (event.ready) {
          this.#ready = true;
          this.#submit();
        } else if (event.done) {
          this.#pending?.resolve(event);
          this.#pending = null;
        } else {
          this.#pending?.emit(event);
        }
      } catch (error) {
        fail(error);
        child.stdin.end();
      }
    });
  }

  #submit() {
    if (!this.#pending) return;
    this.#pending.emit({ ready: true });
    this.#child.stdin.write(JSON.stringify({ source: this.#pending.source }) + '\n');
  }

  run(source, emit) {
    if (this.#pending) throw new Error('Kernel is busy.');
    return new Promise((resolve, reject) => {
      this.#pending = { source, emit, resolve, reject };
      if (this.#ready) this.#submit();
    });
  }

  interrupt() {
    if (this.#ready && this.#pending) this.#child.stdin.write('{"interrupt":true}\n');
  }

  close() {
    this.#pending?.reject(new Error('Kernel stopped.'));
    this.#pending = null;
    this.#child.stdin.end();
    return this.#exit;
  }
}
