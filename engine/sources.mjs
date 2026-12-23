import fs from 'node:fs';
import path from 'node:path';
import { adapterFor } from './registry.mjs';
import { header, enumerate } from './dsh-read.mjs';
import { digest, collect, signature, redact, relativeFile } from './rollouts.mjs';
import { config, userHome, iso, code, labels, same, fault, waiting, groupName, status } from './local.mjs';
const { cwd, base } = config;
const stamp = (s) => s.size + ':' + s.mtimeMs;
export const identity = (source, id) => (source === 'dsh' ? digest(id) : digest(source + '\0' + id));
const quiet = (s, source) => Date.now() - s.mtimeMs >= (source === 'dsh' ? 3500 : 10000);
function stat(file) {
  const s = fs.lstatSync(file);
  if (!s.isFile() || s.isSymbolicLink()) throw fault('BAD_INPUT_PATH');
  return s;
}
export async function discover(source, state, report) {
  const result = new Map(),
    duplicates = new Set();
  function register(entry, s) {
    if (!same(entry.cwd, cwd) || !entry.id || typeof entry.id !== 'string') return;
    const key = identity(source, entry.id);
    if (result.has(key) || duplicates.has(key)) {
      duplicates.add(key);
      result.delete(key);
      return;
    }
    const snapshot = state.transfers?.[key];
    result.set(key, {
      ...entry,
      key,
      source,
      stamp: stamp(s),
      updated: s.mtimeMs,
      quiet: quiet(s, source) || (!!snapshot && !snapshot.pending && snapshot.targetStamp === stamp(s)),
    });
  }
  function failed(e) {
    if (waiting(e)) report.pending++;
    else report.issues.push(code(e));
  }
  if (source === 'dsh') {
    // Skip decompression for files unchanged since the last scan. Revalidate headers before collecting text.
    if (!base || !fs.existsSync(base)) return [];
    for (const file of enumerate(base))
      try {
        const s = stat(file),
          id = path.basename(path.dirname(file)),
          key = identity(source, id),
          old = state.rows[key];
        if ((old?.stamp === stamp(s) && !old.pending) || state.skip[key] === stamp(s)) {
          register({ file, id, createdAt: old?.created ?? s.birthtimeMs, cwd }, s);
          continue;
        }
        if (!quiet(s, source) && report.mode === 'watch') {
          report.pending++;
          continue;
        }
        const h = header(file);
        if (
          h.type !== 'session' ||
          !same(h.cwd, cwd) ||
          typeof h.id !== 'string' ||
          h.id.startsWith('codex-')
        )
          continue;
        if (h.delegationDepth > 0) {
          report.subagents++;
          continue;
        }
        register({ file, id: h.id, createdAt: h.createdAt, cwd: h.cwd }, s);
      } catch (e) {
        failed(e);
      }
  } else {
    const { listExternal } = await import('./agent-read.mjs');
    const adapter = await adapterFor(source);
    const entries = adapter
      ? await adapter.list({ cwd, home: userHome })
      : listExternal(source, cwd, userHome);
    for (const entry of entries)
      try {
        register(entry, stat(entry.file));
      } catch (e) {
        failed(e);
      }
  }
  if (duplicates.size) report.issues.push('DUPLICATE_SOURCE_ID');
  return [...result.values()].sort((a, b) => a.createdAt - b.createdAt);
}
export async function extract(entry, mode) {
  const { source, file, stamp: before } = entry;
  if (!entry.quiet && (mode !== 'sync' || !config.test)) throw Error('source busy');
  if (stamp(stat(file)) !== before) throw Error('source busy');
  let c;
  if (source === 'dsh') {
    const h = header(file);
    if (
      h.type !== 'session' ||
      h.id !== entry.id ||
      h.delegationDepth > 0 ||
      !same(h.cwd, cwd) ||
      h.id.startsWith('codex-')
    )
      throw fault('SOURCE_MISMATCH');
    c = collect(file);
  } else {
    const adapter = await adapterFor(source);
    c = adapter
      ? normalize(await adapter.read(entry, { cwd, home: userHome }))
      : await (await import('./agent-read.mjs')).collectExternal(entry);
  }
  if (stamp(stat(file)) !== before) throw Error('source busy');
  if (c && (!Number.isFinite(c.created) || !c.turns?.length || c.id !== entry.id))
    throw fault('BAD_TRANSCRIPT');
  return c;
}
// Discard vendor metadata before passing third-party transcripts to any writer.
function normalize(c) {
  if (c == null) return null;
  const validTime = (t) => Number.isSafeInteger(t) && t > 0 && t < 253402300800000;
  const stats = { redactions: 0, users: 0, assistant: 0, attachments: 0, goals: 0 };
  const clean = (text) => {
    if (typeof text !== 'string' || !text.replaceAll('\0', '').trim()) throw fault('BAD_TRANSCRIPT');
    return redact(text.replaceAll('\0', '').replaceAll('\r\n', '\n').trim(), stats);
  };
  if (!validTime(c.created) || !Array.isArray(c.turns) || !c.turns.length) throw fault('BAD_TRANSCRIPT');
  const turns = c.turns.map((t) => {
    if (!Array.isArray(t?.answer)) throw fault('BAD_TRANSCRIPT');
    stats.users++;
    stats.assistant += t.answer.length;
    const time = validTime(t.time) ? t.time : c.created;
    return {
      text: clean(t.text),
      answer: t.answer.map(clean),
      time,
      last: validTime(t.last) ? Math.max(time, t.last) : time,
    };
  });
  return {
    id: c.id,
    created: c.created,
    title: clean(c.title || turns[0].text)
      .replace(/\s+/g, ' ')
      .slice(0, 120),
    turns,
    stats,
  };
}
export async function catalog(source, state, client) {
  const info = status(),
    report = {
      mode: 'catalog',
      source,
      cwd,
      automatic: info.automatic.includes(source),
      running: info.running && info.monitor.pluginEnabled,
      paused: info.paused,
      group: state.groups?.[source]?.name ?? groupName(source),
      lastScan: info.lastScan?.sources?.includes(source)
        ? info.lastScan.time
        : (info.monitor?.lastBySource?.[source] ?? state.scanTimes?.[source] ?? null),
      items: [],
      issues: [],
      pending: 0,
      subagents: 0,
    };
  const entries = await discover(source, state, report);
  let listed;
  if (entries.some((e) => state.rows[e.key]) && state.project) {
    try {
      listed = await client.list();
    } catch (e) {
      report.issues.push(code(e));
    }
  }
  for (const e of entries) {
    const old = state.rows[e.key],
      existing = listed?.get(old?.id);
    let title =
        existing?.name ||
        labels[source] +
          ' · ' +
          iso(e.createdAt || e.updated)
            .slice(0, 16)
            .replace('T', ' '),
      status = 'new';
    try {
      if (
        old?.removed ||
        (old &&
          !old.pending &&
          (!fs.existsSync(path.join(config.home, relativeFile(old.created, old.id))) ||
            (listed && !existing)))
      )
        status = 'removed';
      else if (!e.quiet) status = 'pending';
      else if (old?.stamp === e.stamp && !old.pending) status = 'synced';
      else if (state.skip[e.key] === e.stamp) status = 'empty';
      else {
        const c = await extract(e, 'catalog');
        if (!c) status = 'empty';
        else {
          title = c.title;
          if (old) status = !old.pending && signature(c) === old.signature ? 'synced' : 'changed';
        }
      }
    } catch (error) {
      status = waiting(error) ? 'pending' : 'error';
      if (status === 'error') report.issues.push(code(error));
    }
    title = redact(title, { redactions: 0 })
      .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
      .slice(0, 125);
    report.items.push({
      key: e.key,
      title,
      updated: iso(e.updated),
      status,
      selectable: ['new', 'changed', 'synced'].includes(status),
    });
  }
  report.items.sort((a, b) => b.updated.localeCompare(a.updated));
  return report;
}
