import { cp, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const home = process.env.COPILOT_HOME || join(homedir(), '.copilot');
const extension = join(home, 'extensions', 'copilot-jupyter');
const skill = join(home, 'skills', 'notebook');
for (const target of [extension, skill]) {
  if (existsSync(target)) throw new Error('Already exists. Move it aside before installing: ' + target);
}
await mkdir(join(home, 'extensions'), { recursive: true });
await mkdir(join(home, 'skills'), { recursive: true });
await mkdir(extension);
for (const path of ['src', 'panel', 'assets', 'com.github.copilot', 'plugin.json', 'CHANGELOG.md']) {
  await cp(path, join(extension, path), { recursive: true, filter: file => !file.includes('__pycache__') });
}
await mkdir(skill);
await cp('skills/notebook/SKILL.md', join(skill, 'SKILL.md'));
await writeFile(join(extension, 'extension.mjs'), "import './com.github.copilot/extensions/jupyter/extension.mjs';\n", { flag: 'wx' });
console.log('Installed local canvas and skill. Start a new Copilot Desktop session and type /notebook.');
console.log(extension, skill);
