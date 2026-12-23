// A complete, opt-in file adapter. No network, client install or credentials.
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';

export const version = 1;
const valid = (id) => typeof id === 'string' && /^[a-z0-9][a-z0-9-]{0,63}$/.test(id);
const same = (a, b) =>
  typeof a === 'string' && path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
const invalid = () => {
  throw Object.assign(Error('INVALID_SAMPLE'), { code: 'INVALID_SAMPLE' });
};

export function directory({ home, cwd }, create = false) {
  const project = createHash('sha256').update(path.resolve(cwd).toLowerCase()).digest('hex');
  let dir = home;
  for (const name of ['.agent-chat-bridge-sample', project]) {
    dir = path.join(dir, name);
    if (create && !fs.existsSync(dir)) fs.mkdirSync(dir, { mode: 0o700 });
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink())) invalid();
  }
  return dir;
}

function load(file) {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > 16777216) invalid();
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

export function list(context) {
  const dir = directory(context);
  if (!fs.existsSync(dir)) return [];
  const entries = [];
  for (const d of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!d.isFile() || !d.name.endsWith('.json')) continue;
    const id = d.name.slice(0, -5);
    if (!valid(id)) continue;
    const file = path.join(dir, d.name);
    const data = load(file);
    if (data.id === id && same(data.cwd, context.cwd) && Number.isSafeInteger(data.created)) {
      entries.push({ file, id, cwd: data.cwd, createdAt: data.created });
    }
  }
  return entries;
}

export function read(entry, context) {
  if (!valid(entry.id) || !same(entry.file, path.join(directory(context), entry.id + '.json'))) invalid();
  const data = load(entry.file);
  if (data.id !== entry.id || !same(data.cwd, context.cwd)) invalid();
  return data;
}

export function write({ title, created, turns }, context) {
  const { id, cwd } = context;
  if (!valid(id)) invalid();
  const body = JSON.stringify({ id, cwd, title, created, turns }, null, 2);
  if (Buffer.byteLength(body) > 16777216) invalid();
  const dir = directory(context, true);
  const file = path.join(dir, id + '.json');
  const temp = path.join(dir, randomUUID() + '.tmp');
  fs.writeFileSync(temp, body, { flag: 'wx', mode: 0o600, flush: true });
  try {
    fs.linkSync(temp, file);
  } finally {
    fs.unlinkSync(temp);
  }
  return { file };
}
