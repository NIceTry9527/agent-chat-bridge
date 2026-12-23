// Local files only. Never execute transcript content or follow attachment references.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { digest, redact } from './rollouts.mjs';
const labels = { claude: 'Claude Code', gemini: 'Gemini CLI', pi: 'Pi' };
const validId = (s) => typeof s === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,199}$/.test(s);
const norm = (v) =>
  path
    .normalize(v)
    .replace(/^\\\\\?\\/, '')
    .replace(/[\\/]+$/, '');
const key = (v) => (process.platform === 'win32' ? norm(v).toLowerCase() : norm(v));
const matches = (v, cwd) => typeof v === 'string' && path.isAbsolute(v) && key(v) === key(cwd);
function stamp(v) {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Date.parse(v) : NaN;
  return Number.isFinite(n) && n > 0 && n < 253402300800000 ? n : 0;
}
function list(dir) {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}
function safe(home, target, file = false) {
  if (!path.isAbsolute(home) || !path.isAbsolute(target)) return false;
  const parts = path.relative(home, target).split(path.sep);
  if (parts.some((s) => !s || s === '.' || s === '..' || s.includes(':'))) return false;
  try {
    let p = home;
    for (const [i, name] of parts.entries()) {
      p = path.join(p, name);
      const st = fs.lstatSync(p);
      if (st.isSymbolicLink()) return false;
      if (file && i === parts.length - 1) return st.isFile() && st.nlink === 1;
      if (!st.isDirectory()) return false;
    }
    return !file;
  } catch {
    return false;
  }
}
function hint(home, file, max) {
  try {
    if (safe(home, file, true) && fs.statSync(file).size <= max) return fs.readFileSync(file, 'utf8').trim();
  } catch {}
  return '';
}
function hashes(cwd) {
  const names = new Set([cwd, norm(cwd), key(cwd)]);
  if (process.platform === 'win32') {
    for (const p of [...names]) {
      names.add(p.replace(/^[a-z]:/i, (x) => x.toUpperCase()));
      names.add(p.replace(/^[a-z]:/i, (x) => x.toLowerCase()));
    }
    for (const p of [...names]) names.add(p.replaceAll('\\', '/'));
  }
  return new Set([...names].map(digest));
}
export function externalRoots(source, cwd, home = os.homedir()) {
  if (!Object.hasOwn(labels, source) || !path.isAbsolute(cwd) || !path.isAbsolute(home)) return [];
  const project = norm(cwd);
  if (source === 'claude') {
    const root = path.join(home, '.claude', 'projects'),
      slug = project.replace(/[^a-zA-Z0-9]/g, '-');
    if (slug.length <= 200) return [path.join(root, slug)];
    if (!safe(home, root)) return [];
    return list(root)
      .filter(
        (d) =>
          d.isDirectory() && !d.isSymbolicLink() && key(d.name).startsWith(key(slug.slice(0, 200)) + '-'),
      )
      .map((d) => path.join(root, d.name));
  }
  if (source === 'pi') {
    const root = path.join(home, '.pi', 'agent', 'sessions');
    const slug = '--' + project.replace(/^[/\\]/, '').replace(/[/\\:]/g, '-') + '--';
    return [...new Set([slug, slug.replace(/^--([a-zA-Z])--/, '--$1-')])].map((s) => path.join(root, s));
  }
  const root = path.join(home, '.gemini', 'tmp'),
    slugs = hashes(cwd);
  try {
    const reg = JSON.parse(hint(home, path.join(home, '.gemini', 'projects.json'), 2097152) || '{}');
    for (const [loc, slug] of Object.entries(reg.projects ?? {}))
      if (matches(loc, cwd) && typeof slug === 'string' && /^[a-z0-9-]{1,150}$/i.test(slug)) slugs.add(slug);
  } catch {}
  const base = path
    .basename(project)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-|-$/g, '');
  if (base) slugs.add(base);
  if (safe(home, root))
    for (const d of list(root)) {
      if (!d.isDirectory() || d.isSymbolicLink() || !/^[-a-z0-9]{1,150}$/i.test(d.name)) continue;
      const marker = hint(home, path.join(root, d.name, '.project_root'), 32768);
      if (marker) {
        if (matches(marker, cwd)) slugs.add(d.name);
        else slugs.delete(d.name);
      }
    }
  return [...slugs].map((s) => path.join(root, s, 'chats'));
}
// Bound header probes for JSONL. Legacy Gemini uses whole-file JSON.
function* lines(file, headerOnly = false) {
  const fd = fs.openSync(file, 'r'),
    block = Buffer.allocUnsafe(headerOnly ? 8192 : 65536);
  let bytes = 0,
    pending = [],
    len = 0;
  try {
    while (true) {
      const n = fs.readSync(fd, block, 0, block.length, null);
      if (!n) break;
      bytes += n;
      const b = block.subarray(0, n);
      let start = 0,
        pos;
      while ((pos = b.indexOf(10, start)) >= 0) {
        const p = b.subarray(start, pos);
        const row = (pending.length ? Buffer.concat([...pending, p]) : p).toString('utf8').trim();
        pending = [];
        len = 0;
        start = pos + 1;
        if (row) yield JSON.parse(row);
      }
      if (start < n) {
        pending.push(Buffer.from(b.subarray(start)));
        len += n - start;
      }
      if (headerOnly && bytes >= 1048576 && bytes > len) return;
      if (len > 67108864) throw Error('oversized transcript record');
    }
    const tail = Buffer.concat(pending).toString('utf8').trim();
    if (tail) yield JSON.parse(tail);
  } catch (e) {
    if (e instanceof SyntaxError) throw Error('in-progress');
    throw e;
  } finally {
    fs.closeSync(fd);
  }
}
const child = (e) =>
  e?.isSidechain === true ||
  e?.isSubagent === true ||
  e?.isSubAgent === true ||
  !!e?.agentId ||
  !!e?.subagentId ||
  !!e?.parentSessionId ||
  !!e?.parentSession ||
  ['subagent', 'sub-agent', 'sidechain'].includes(String(e?.kind ?? e?.sessionKind ?? '').toLowerCase());
const primary = (e) => e && ['user', 'assistant'].includes(e.type) && !e.isMeta && !e.isCompactSummary;
const fileRows = (file, quick) =>
  file.endsWith('.json') ? [JSON.parse(fs.readFileSync(file, 'utf8').trim())] : lines(file, quick);
function head(source, file, cwd) {
  if (file.endsWith('.json') && fs.statSync(file).size > 67108864) return null;
  for (const raw of fileRows(file, true)) {
    const item = raw?.$set ?? raw;
    if (!item || typeof item !== 'object') continue;
    if (child(item)) return null;
    let id, createdAt;
    if (source === 'claude') {
      if (!primary(item)) continue;
      if (!matches(item.cwd, cwd)) return null;
      id = item.sessionId;
      createdAt = stamp(item.timestamp);
    } else if (source === 'pi') {
      if (item.type !== 'session' || !matches(item.cwd, cwd)) return null;
      id = item.id;
      createdAt = stamp(item.timestamp);
    } else {
      if (!hashes(cwd).has(item.projectHash) || (item.kind && item.kind !== 'main')) return null;
      if (item.cwd && !matches(item.cwd, cwd)) return null;
      id = item.sessionId;
      createdAt = stamp(item.startTime);
    }
    if (!validId(id) || !createdAt) return null;
    return { source, file, cwd, id, createdAt };
  }
  return null;
}
const acceptable = (source, name) =>
  source === 'gemini'
    ? /^session-[a-zA-Z0-9_.-]+\.jsonl?$/.test(name)
    : /^[a-zA-Z0-9._-]+\.jsonl$/.test(name) && !/^\.|^(?:agent|subagent)-/i.test(name);
export function listExternal(source, cwd, home = os.homedir()) {
  const found = new Map();
  for (const root of externalRoots(source, cwd, home)) {
    if (!safe(home, root)) continue;
    for (const d of list(root)) {
      if (!d.isFile() || d.isSymbolicLink() || !acceptable(source, d.name)) continue;
      const file = path.join(root, d.name);
      if (!safe(home, file, true)) continue;
      try {
        const entry = head(source, file, cwd);
        if (!entry) continue;
        const prev = found.get(entry.id);
        if (!prev || fs.statSync(file).mtimeMs > fs.statSync(prev.file).mtimeMs)
          found.set(entry.id, { ...entry, home });
      } catch {
        /* A partially written header is retried on the next scan. */
      }
    }
  }
  return [...found.values()].sort((a, b) => a.createdAt - b.createdAt);
}
// Reconstruct the active branch, excluding inactive sibling turns.
function branch(rows, idKey, parentKey, actors) {
  if (!rows.some((r) => r[idKey] && r[parentKey])) return rows;
  const map = new Map(rows.filter((r) => r[idKey]).map((r) => [r[idKey], r]));
  let r = rows.findLast(actors);
  const chain = [],
    seen = new Set();
  while (r && !seen.has(r)) {
    seen.add(r);
    chain.push(r);
    r = map.get(r[parentKey]);
  }
  return chain.reverse();
}
function readGemini(entry) {
  const byId = new Map();
  let title = '';
  for (const e of fileRows(entry.file, false)) {
    if (!e || typeof e !== 'object') continue;
    const meta = e.$set ?? e;
    if (
      (meta.sessionId && meta.sessionId !== entry.id) ||
      (meta.projectHash && !hashes(entry.cwd).has(meta.projectHash)) ||
      child(meta) ||
      (meta.kind && meta.kind !== 'main')
    )
      return null;
    if (typeof meta.summary === 'string') title = meta.summary;
    if (typeof e.$rewindTo === 'string') {
      if (!byId.has(e.$rewindTo)) throw Error('in-progress');
      let drop = false;
      for (const id of byId.keys()) {
        if (drop) byId.delete(id);
        else if (id === e.$rewindTo) drop = true;
      }
    } else if (e.$patch) {
      const p = e.$patch;
      for (const update of [p, ...(Array.isArray(p.updates) ? p.updates : [])]) {
        const msg = byId.get(update?.id);
        if (msg && update.content !== undefined) msg.content = update.content;
      }
      if (Array.isArray(p.removeIds)) for (const id of p.removeIds) byId.delete(id);
      if (Array.isArray(p.orderIds))
        for (const id of p.orderIds) {
          const msg = byId.get(id);
          if (msg) {
            byId.delete(id);
            byId.set(id, msg);
          }
        }
    } else {
      for (const m of Array.isArray(meta.messages) ? meta.messages : meta.type ? [meta] : []) {
        if (!m || typeof m !== 'object') continue;
        byId.set(m.id || Symbol(), m);
      }
    }
  }
  return { title, rows: [...byId.values()] };
}
const hidden =
  /^\s*(?:<(?:system-reminder|session_context|hook_context|command-name|command-message|command-args|local-command-(?:stdout|stderr|caveat)|task-notification|teammate-message|tool_result|ide_opened_file|ide_selection|user-prompt-submit-hook|subagent_notification)(?:\s|>)|\[Request interrupted by user)/i;
function messageText(content, label, stats, user, imported) {
  const parts = Array.isArray(content) ? content : [content],
    text = [];
  for (const part of parts) {
    if (!part) continue;
    if (typeof part === 'string') {
      if (imported || !hidden.test(part)) text.push(part);
      continue;
    }
    if (
      part.thought ||
      part.functionResponse ||
      part.functionCall ||
      part.executableCode ||
      part.codeExecutionResult
    )
      continue;
    if (
      (!part.type || part.type === 'text') &&
      typeof part.text === 'string' &&
      (imported || !hidden.test(part.text))
    )
      text.push(part.text);
    else if (
      user &&
      (part.inlineData || part.fileData || ['image', 'file', 'document'].includes(part.type))
    ) {
      stats.attachments++;
      text.push('[' + label + ' 附件，原文件留在 ' + label + ']');
    }
  }
  return text.join('\n');
}
export function collectExternal(entry) {
  const { source, home = os.homedir(), file, cwd, id, createdAt } = entry;
  if (!Object.hasOwn(labels, source) || !acceptable(source, path.basename(file)) || !safe(home, file, true))
    return null;
  if (!externalRoots(source, cwd, home).some((dir) => key(dir) === key(path.dirname(file)))) return null;
  const h = head(source, file, cwd);
  if (!h || h.id !== id || h.createdAt !== createdAt) return null;
  let rows = [],
    title = '';
  if (source === 'gemini') {
    const g = readGemini(entry);
    if (!g) return null;
    rows = g.rows;
    title = g.title;
  } else if (source === 'claude') {
    for (const e of lines(file)) {
      if (!e || child(e)) continue;
      if (e.type === 'custom-title' && typeof e.customTitle === 'string') title = e.customTitle;
      if (primary(e) && (!matches(e.cwd, cwd) || e.sessionId !== id)) return null;
      if (e.uuid || primary(e)) rows.push(e);
    }
    rows = branch(rows, 'uuid', 'parentUuid', primary).filter(primary);
  } else {
    for (const e of lines(file)) {
      if (!e || child(e)) continue;
      if (e.type === 'session_info' && typeof e.name === 'string') title = e.name;
      if (e.type === 'session') {
        if (e.id !== id || !matches(e.cwd, cwd)) return null;
        continue;
      }
      if (e.id || e.type === 'message') rows.push(e);
    }
    rows = branch(rows, 'id', 'parentId', (e) => e.id || e.type === 'message').filter(
      (e) => e.type === 'message',
    );
  }
  const label = labels[source],
    turns = [],
    stats = { redactions: 0, attachments: 0, users: 0, assistant: 0, goals: 0 };
  let current,
    pending = false;
  const clean = (v) => redact(v.replace(/\r\n/g, '\n').replace(/\0/g, '').trim(), stats);
  for (const row of rows) {
    const gem = source === 'gemini',
      msg = gem ? row : row.message;
    if (!msg || child(msg)) continue;
    const role = gem ? row.type : msg.role;
    if (!['user', gem ? 'gemini' : 'assistant'].includes(role)) continue;
    if (source === 'claude' && row.type !== role) continue;
    const user = role === 'user';
    if (!user && (!current || row.isApiErrorMessage || msg.model === '<synthetic>')) continue;
    const body = user && gem ? (msg.displayContent ?? msg.content) : msg.content;
    const imported = row.dshTransfer === 'text-v1';
    let content = clean(messageText(body, label, stats, user, imported));
    if (user && gem && imported) content = content.replace(/^\u2060/, '');
    const t = stamp(row.timestamp) || stamp(msg.timestamp) || current?.last || createdAt;
    if (user) {
      if (!content || (gem && !imported && /^[/\?]/.test(content))) continue;
      current = { text: content, time: t, last: t, answer: [] };
      turns.push(current);
      stats.users++;
      pending = !imported;
    } else {
      const tools =
        Array.isArray(body) &&
        body.some((x) => (x && ['toolCall', 'tool_use'].includes(x.type)) || x?.functionCall);
      pending = !!(
        tools ||
        msg.toolCalls?.length ||
        ['toolUse', 'tool_use'].includes(msg.stopReason ?? msg.stop_reason)
      );
      if (content) {
        current.answer.push(content);
        current.last = Math.max(t, current.time);
        stats.assistant++;
      }
    }
  }
  if (!turns.length) return null;
  if (pending) throw Error('in-progress');
  const shown = clean(title) || turns[0].text;
  return {
    turns,
    stats,
    created: createdAt,
    id,
    title: label + ' · ' + shown.replace(/\s+/g, ' ').slice(0, 92),
  };
}
