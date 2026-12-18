import { randomUUID } from 'node:crypto';
import { chmod, lstat, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';

export const languages = { '.py': '', '.js': '%%jsnode\n', '.ts': '%%typescript\n',
  '.ps1': '%%powershell\n', '.sql': '%%sql\n' };

// The link comes only from a file chosen in this launcher. Notebook metadata
// cannot choose a write destination or supply the baseline.
export function sourceLink(path, original, language, cells) {
  const root = dirname(path);
  const eol = original.match(/\r\n|\r|\n/)?.[0] ?? '\n';
  const normalize = text => text.replace(/\r\n?/g, '\n');
  if (normalize(original).replace(/\n/g, eol) !== original) return;
  const offset = original.startsWith('\uFEFF') ? 1 : 0;
  let anchors = [offset];
  if (!language && cells[0].cell_type !== 'raw') {
    // Markers may contain a copy of a cell's first line. Only match code between markers.
    anchors = [];
    let cursor = offset;
    for (const m of original.slice(offset).matchAll(/^#[ \t]*%%[^\r\n]*(?:\r\n?|\n|$)/gm)) {
      const index = offset + m.index;
      if (original.slice(cursor, index).trim()) anchors.push(cursor);
      cursor = index + m[0].length;
    }
    if (original.slice(cursor).trim() || !anchors.length) anchors.push(cursor);
  }
  const groups = cells.map((cell, i) => {
    const source = cell.source.slice(cell.cell_type === 'raw' ? 0 : language.length).replace(/\n/g, eol);
    const start = anchors[i];
    if (start === undefined || !original.startsWith(source, start)) throw new Error('Could not map the source to its original file.');
    return { ids: [cell.id], start, end: start + source.length };
  });
  let pending;
  async function verify() {
    const stat = await lstat(path);
    if (!stat.isFile() || stat.nlink !== 1 || await realpath(root) !== root ||
        stat.size !== Buffer.byteLength(original) || !(await readFile(path)).equals(Buffer.from(original))) {
      throw new Error('Source changed or moved on disk. Reopen it and review your changes again.');
    }
    return stat;
  }
  return {
    get info() { return { name: basename(path), groups: groups.map(g => g.ids) }; },
    remap(focus) {
      if (!focus?.split && !focus?.selection) return;
      const ids = focus.selection?.map(item => item.cellId) ?? [focus.cellId];
      const targets = groups.filter(g => g.ids.some(id => ids.includes(id)));
      if (!targets.length) return;
      pending = undefined;
      if (targets.length !== 1 || !ids.every(id => targets[0].ids.includes(id))) {
        for (const target of targets) target.ids = [];
        return;
      }
      const group = targets[0];
      const replacements = focus.proposal.cells.filter(c => c.cell_type === 'code').map(c => c.id);
      group.ids = group.ids.flatMap(id => id === ids[0] ? replacements : ids.includes(id) ? [] : [id]);
    },
    async preview(parts) {
      if (!Array.isArray(parts) || !parts.length) throw new Error('Select a mapped code cell.');
      const group = groups.find(g => g.ids.length === parts.length && parts.every((p, i) => p.id === g.ids[i]));
      if (!group) throw new Error('The original steps moved or were removed. Reopen the source file.');
      const code = parts.map(p => {
        if (typeof p.source !== 'string' || !p.source.startsWith(language) ||
            (!language && /^%%/m.test(p.source))) throw new Error('The cell language must match the original file.');
        return normalize(p.source.slice(language.length));
      }).join('\n\n');
      const before = original.slice(group.start, group.end);
      let after = code.replace(/\n/g, eol);
      if (before.endsWith(eol) && !after.endsWith(eol)) after += eol;
      if (after === before) throw new Error('No changes to apply.');
      if (Buffer.byteLength(after) > 2_000_000) throw new Error('This change is too large.');
      await verify();
      pending = { token: randomUUID(), group, after };
      return { name: basename(path), token: pending.token, before: normalize(before), after: normalize(after),
        line: normalize(original.slice(0, group.start)).split('\n').length };
    },
    async apply(token) {
      if (!pending || !token || pending.token !== token) throw new Error('Preview this change again.');
      const { group, after } = pending;
      pending = undefined;
      const next = original.slice(0, group.start) + after + original.slice(group.end);
      const stat = await verify();
      const temp = join(root, '.cj-' + randomUUID() + '.tmp');
      await writeFile(temp, next, { flag: 'wx', mode: 0o600 });
      try {
        await chmod(temp, stat.mode & 0o777);
        await verify();
        await rename(temp, path);
      } finally { await rm(temp, { force: true }); }
      const delta = next.length - original.length;
      for (const g of groups) {
        if (g.start > group.start) { g.start += delta; g.end += delta; }
      }
      group.end += delta;
      original = next;
    },
  };
}
