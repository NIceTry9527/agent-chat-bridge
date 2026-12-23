// Publish complete snapshots only. Do not start a model, change provider settings,
// update another agent's index in place, or append to a user's live session.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { digest, uid } from './rollouts.mjs';
import { listExternal } from './agent-read.mjs';

const iso = (ms) => new Date(ms).toISOString();
const canonical = (v) => (process.platform === 'win32' ? path.resolve(v).toLowerCase() : path.resolve(v));
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const reserved = /^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i;
function fail(code) {
  throw Object.assign(new Error(code), { code });
}
function stat(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}
// Every path component must be a real directory, never a redirected folder.
function directory(base, name, create = true) {
  if (!name || /[\\/:\x00-\x1f]/.test(name) || /[ .]$/.test(name) || reserved.test(name))
    fail('BAD_TARGET_PATH');
  const dir = path.join(base, name);
  if (!stat(dir)) {
    if (!create) return null;
    try {
      fs.mkdirSync(dir, { mode: 0o700 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  const s = stat(dir);
  if (!s?.isDirectory() || s.isSymbolicLink()) fail('BAD_TARGET_PATH');
  return dir;
}
function readControl(file, maxBytes) {
  const s = stat(file);
  if (!s) return null;
  if (!s.isFile() || s.isSymbolicLink() || s.nlink !== 1 || s.size > maxBytes) fail('BAD_TARGET_PATH');
  return fs
    .readFileSync(file, 'utf8')
    .replace(/^\uFEFF/, '')
    .trim();
}
function publish(file, body) {
  const temp = path.join(path.dirname(file), '.transfer-' + randomUUID() + '.tmp');
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, body);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    // Hard-link publication is atomic and fails if the name is already occupied.
    fs.linkSync(temp, file);
  } finally {
    fs.unlinkSync(temp);
  }
}
function claudeSlug(cwd) {
  const slug = cwd.replace(/[^a-zA-Z0-9]/g, '-');
  if (slug.length <= 200) return slug;
  let h = 0;
  for (let i = 0; i < cwd.length; i++) h = (31 * h + cwd.charCodeAt(i)) | 0;
  return slug.slice(0, 200) + '-' + Math.abs(h).toString(36);
}
// Gemini registers .project_root markers when it next opens the project.
// Prefer its existing mapping and never replace projects.json, even on first use.
function geminiDir(home, cwd) {
  const base = directory(home, '.gemini'),
    tmp = directory(base, 'tmp'),
    history = directory(base, 'history', false);
  const project = canonical(cwd),
    raw = readControl(path.join(base, 'projects.json'), 2 * 1024 * 1024);
  let registry = {};
  if (raw !== null) {
    try {
      registry = JSON.parse(raw).projects;
    } catch {
      fail('BAD_GEMINI_REGISTRY');
    }
    if (!registry || typeof registry !== 'object' || Array.isArray(registry)) fail('BAD_GEMINI_REGISTRY');
  }
  const roots = [tmp, history].filter(Boolean),
    used = new Set(),
    owned = new Set();
  const valid = (slug) => typeof slug === 'string' && /^[a-z0-9-]{1,150}$/.test(slug) && !reserved.test(slug);
  let chosen;
  for (const [loc, slug] of Object.entries(registry)) {
    if (canonical(loc) === project) {
      if (!valid(slug) || (chosen && chosen !== slug)) fail('BAD_GEMINI_REGISTRY');
      chosen = slug;
    } else used.add(slug);
  }
  const marker = (dir) => readControl(path.join(dir, '.project_root'), 32768);
  if (!chosen) {
    for (const root of roots)
      for (const d of fs.readdirSync(root, { withFileTypes: true })) {
        if (!d.isDirectory() || d.isSymbolicLink() || !valid(d.name)) continue;
        const owner = marker(path.join(root, d.name));
        if (owner && canonical(owner) === project) owned.add(d.name);
      }
    if (owned.size > 1) fail('GEMINI_PROJECT_CONFLICT');
    chosen = [...owned][0];
  }
  if (!chosen) {
    const name =
      path
        .basename(project)
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '')
        .slice(0, 130) || 'project';
    for (let i = 0; i < 10000; i++) {
      const key = i ? name + '-' + i : name;
      if (valid(key) && !used.has(key) && !roots.some((dir) => stat(path.join(dir, key)))) {
        chosen = key;
        break;
      }
    }
  }
  if (!chosen || used.has(chosen)) fail('GEMINI_PROJECT_CONFLICT');
  for (const root of roots) {
    const dir = directory(root, chosen, false);
    if (!dir) continue;
    const owner = marker(dir);
    if (owner !== null && (!owner || canonical(owner) !== project)) fail('GEMINI_PROJECT_CONFLICT');
  }
  const dir = directory(tmp, chosen);
  if (marker(dir) === null) publish(path.join(dir, '.project_root'), project);
  if (canonical(marker(dir) || '.') !== project) fail('GEMINI_PROJECT_CONFLICT');
  return directory(dir, 'chats');
}
function destination(target, home, cwd, id, created) {
  if (target === 'claude') {
    const dir = ['.claude', 'projects', claudeSlug(cwd)].reduce((dir, s) => directory(dir, s), home);
    return path.join(dir, id + '.jsonl');
  }
  if (target === 'pi') {
    const key = '--' + cwd.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--';
    const dir = ['.pi', 'agent', 'sessions', key].reduce((dir, s) => directory(dir, s), home);
    return path.join(dir, iso(created).replace(/[:.]/g, '-') + '_' + id + '.jsonl');
  }
  const dir = geminiDir(home, cwd),
    date = iso(created).slice(0, 16).replace(':', '-');
  const prefix = 'session-' + date + '-',
    suffix = id.slice(0, 8) + '.jsonl';
  for (let i = 0; i < 10000; i++) {
    const candidate = path.join(dir, prefix + (i ? i + '-' : '') + suffix);
    if (!stat(candidate)) return candidate;
  }
  fail('GEMINI_NAME_CONFLICT');
}
function serialize(target, c, { cwd, id, now }) {
  const rows = [],
    created = c.created,
    title = String(c.title || '')
      .replace(/[\x00-\x1f]+/g, ' ')
      .trim();
  const marker = { dshTransfer: 'text-v1' };
  if (target === 'pi') rows.push({ type: 'session', version: 3, id, cwd, timestamp: iso(created) });
  if (target === 'gemini')
    rows.push({
      sessionId: id,
      projectHash: digest(cwd),
      startTime: iso(created),
      lastUpdated: iso(now),
      kind: 'main',
      summary: title,
    });
  let parent = null,
    n = 0;
  function message(user, text, time) {
    const role = user ? 'user' : 'assistant',
      timestamp = iso(time),
      key = uid(id + ':' + ++n);
    const content = [{ type: 'text', text }];
    if (target === 'claude') {
      const message = user
        ? { role, content: text }
        : {
            role,
            content,
            id: 'msg_' + key.replaceAll('-', ''),
            type: 'message',
            model: 'imported-history',
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 },
          };
      rows.push({
        parentUuid: parent,
        isSidechain: false,
        userType: 'external',
        cwd,
        sessionId: id,
        type: role,
        message,
        uuid: key,
        timestamp,
        ...marker,
      });
      parent = key;
    } else if (target === 'pi') {
      const message = { role, content, timestamp: time };
      // Pi excludes virtual entries when restoring the provider for a new response.
      if (!user)
        Object.assign(message, {
          api: 'pi-virtual',
          provider: 'imported',
          model: 'history',
          stopReason: 'stop',
          usage: {
            input: 0,
            output: 0,
            cacheRead: 0,
            cacheWrite: 0,
            totalTokens: 0,
            cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
          },
        });
      const short = n.toString(16).padStart(8, '0');
      rows.push({ type: 'message', id: short, parentId: parent, timestamp, message, ...marker });
      parent = short;
    } else {
      // Protect transcript text that Gemini would otherwise drop as a local command.
      if (user && /^(?:[/?\u2060]|<(?:session|hook)_context>)/.test(text)) text = '\u2060' + text;
      rows.push({ id: key, timestamp, type: user ? 'user' : 'gemini', content: [{ text }], ...marker });
    }
  }
  for (const t of c.turns) {
    if (
      !t ||
      typeof t.text !== 'string' ||
      !t.text.trim() ||
      !Array.isArray(t.answer) ||
      t.answer.some((x) => typeof x !== 'string')
    )
      fail('BAD_TRANSCRIPT');
    const time = Number.isFinite(t.time) ? t.time : created;
    message(true, t.text, time);
    const answer = t.answer.join('\n\n');
    if (answer) message(false, answer, Math.max(time, Number.isFinite(t.last) ? t.last : time));
  }
  if (title && target === 'claude') rows.push({ type: 'custom-title', customTitle: title, sessionId: id });
  if (title && target === 'pi')
    rows.push({
      type: 'session_info',
      id: (n + 1).toString(16).padStart(8, '0'),
      parentId: parent,
      timestamp: iso(now),
      name: title,
    });
  return rows.map((item) => JSON.stringify(item)).join('\n') + '\n';
}
export async function writeExternal(target, c, { cwd, home, id, now = Date.now() }) {
  if (!['claude', 'gemini', 'pi'].includes(target) || typeof id !== 'string' || !uuid.test(id))
    fail('BAD_TARGET');
  if (
    !path.isAbsolute(cwd) ||
    !path.isAbsolute(home) ||
    !Number.isFinite(now) ||
    !Number.isFinite(c?.created) ||
    c.created <= 0 ||
    !Array.isArray(c.turns) ||
    !c.turns.length
  )
    fail('BAD_TRANSCRIPT');
  cwd = path.resolve(cwd);
  home = path.resolve(home);
  const s = stat(home);
  if (!s?.isDirectory() || s.isSymbolicLink()) fail('BAD_TARGET_PATH');
  const body = serialize(target, c, { cwd, id, now });
  if (listExternal(target, cwd, home).some((e) => e.id.toLowerCase() === id.toLowerCase())) fail('EEXIST');
  const file = destination(target, home, cwd, id, c.created);
  publish(file, body);
  return { file };
}
