// All non-Codex destinations are manual, independent snapshots. Never write to
// the source, existing sessions, or other agents' running processes.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { adapterFor } from './registry.mjs';
import { rpc } from './cxrpc.mjs';
import { listCodex, collectCodex } from './codex-read.mjs';
import { discover, extract, identity } from './sources.mjs';
import {
  config,
  userHome,
  root,
  exePath,
  labels,
  iso,
  status,
  fault,
  code,
  waiting,
  same,
} from './local.mjs';
import { redact, signature } from './rollouts.mjs';
import { writeExternal } from './external-write.mjs';
const { base, cwd } = config;
const titleOf = (title) =>
  redact(String(title), { redactions: 0 })
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ')
    .trim()
    .slice(0, 125);
const protectedStamp = (file) => {
  const s = fs.lstatSync(file);
  return s.size + ':' + s.mtimeMs;
};
function resume(target, id) {
  if (!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)) throw fault('INVALID_MAPPING');
  return (
    {
      dsh: '在 DSH 打开 ' + cwd + '，刷新会话列表并查找上方标题。若未显示，请检查未分组会话。',
      claude: 'claude --resume ' + id,
      gemini: 'gemini --resume ' + id,
      pi: 'pi --session ' + id,
    }[target] ?? '在 ' + labels[target] + ' 中打开会话 ' + id
  );
}
async function describe(entries, source, target, report, history) {
  const info = status();
  const result = {
    source,
    target,
    automatic: false,
    running: info.running && info.monitor.pluginEnabled,
    paused: info.paused,
    cwd,
    lastScan: iso(),
    items: [],
    issues: report.issues,
    pending: report.pending,
    subagents: report.subagents,
  };
  for (const e of entries) {
    const old = history.get(e.key);
    let title =
        e.title ||
        labels[source] +
          ' · ' +
          iso(e.createdAt || e.updated)
            .slice(0, 16)
            .replace('T', ' '),
      state = 'new';
    try {
      if (!e.quiet) state = 'pending';
      else if (source !== 'codex') {
        const c = await extract(e, 'catalog');
        if (!c) state = 'empty';
        else {
          title = c.title;
          if (old) state = old.signature === signature(c) ? 'synced' : 'changed';
        }
      } else if (old) state = old.stamp === e.stamp ? 'synced' : 'changed';
    } catch (err) {
      state = waiting(err) ? 'pending' : 'error';
      if (state === 'error' && result.issues.length < 20) result.issues.push(code(err));
    }
    result.items.push({
      key: e.key,
      title: titleOf(title),
      updated: iso(e.updated),
      status: state,
      selectable: ['new', 'synced', 'changed'].includes(state),
    });
  }
  result.items.sort((a, b) => b.updated.localeCompare(a.updated));
  return result;
}
async function destination(target, id) {
  // Re-discover through the normal reader. Do not trust a user-editable path in the ledger.
  const probe = { mode: 'catalog', issues: [], pending: 0, subagents: 0 };
  const candidates = await discover(target, { rows: {}, skip: {} }, probe);
  const file = candidates.find((e) => e.id === id);
  if (file) return file;
  if (probe.issues.length || probe.pending) throw fault('READBACK_UNAVAILABLE');
  return null;
}
async function copyOne(source, target, entry, c, state, flush, report) {
  const sig = signature(c),
    ledger = (state.transfers ??= {});
  let match,
    rec,
    file,
    created = false;
  // An existing snapshot is safe to reuse only while its body still matches.
  for (const old of Object.values(ledger).reverse()) {
    if (old.target !== target || old.sourceKey !== entry.key || old.signature !== sig) continue;
    const previous = await destination(target, old.id);
    if (!previous) continue;
    const body = await extract(
      { ...previous, quiet: previous.quiet || previous.stamp === old.targetStamp || old.pending },
      'readback',
    );
    if (body && signature(body) === sig) {
      match = previous;
      rec = old;
      file = previous.file;
      break;
    }
    if (old.pending) throw fault('READBACK_MISMATCH');
  }
  c.title = titleOf(c.title);
  if (!match) {
    if (target === 'dsh' && (!base || !fs.existsSync(base))) throw fault('DSH_BASE_UNAVAILABLE');
    const id = randomUUID(),
      now = Date.now();
    rec = {
      id,
      source,
      sourceKey: entry.key,
      target,
      signature: sig,
      stamp: entry.stamp,
      now,
      pending: true,
    };
    // Register before publication so an interrupted transfer cannot be echoed back by the listener.
    ledger[identity(target, id)] = rec;
    flush();
    const opts = { id, now, cwd, base, home: userHome };
    const adapter = await adapterFor(target);
    const saved = adapter
      ? await adapter.write(c, opts)
      : target === 'dsh'
        ? await (await import('./dsh-write.mjs')).writeDsh(c, opts)
        : await writeExternal(target, c, opts);
    created = true;
    file = saved.file;
    match = await destination(target, id);
    if (!match || !same(match.file, file)) throw fault('READBACK_MISSING');
    const check = await extract({ ...match, quiet: true }, 'readback');
    if (!check || signature(check) !== sig) throw fault('READBACK_MISMATCH');
  }
  if (protectedStamp(file) !== match.stamp) throw Error('writer busy');
  rec.pending = false;
  rec.stamp = entry.stamp;
  rec.targetStamp = match.stamp;
  flush();
  if (created) report.created++;
  else report.unchanged++;
  report.verified++;
  report.results.push({ id: rec.id, key: entry.key, title: c.title, file, resume: resume(target, rec.id) });
}
export async function transfer({ source, allProjects, target, keys, state, flush, report }) {
  let client;
  try {
    if (source === 'codex') client = await rpc(exePath(), config.home, root, config.test === true);
    const entries = client
      ? await listCodex(client.ask, allProjects, report)
      : await discover(source, state, report);
    const history = new Map();
    for (const rec of Object.values(state.transfers ?? {}))
      if (rec.target === target && rec.source === source && !rec.pending) history.set(rec.sourceKey, rec);
    if (!keys) return await describe(entries, source, target, report, history);
    const chosen = entries.filter((e) => keys.has(e.key));
    if (chosen.length !== keys.size) throw fault('SELECTION_CHANGED');
    Object.assign(report, { source, target, results: [] });
    for (const e of chosen) {
      try {
        const c = client ? await collectCodex(client.ask, e) : await extract(e, 'select');
        if (!c) {
          report.skipped++;
          continue;
        }
        await copyOne(source, target, e, c, state, flush, report);
      } catch (err) {
        if (waiting(err)) report.pending++;
        else report.issues.push(code(err));
        if (report.issues.length >= 6) break;
      }
    }
    return report;
  } finally {
    if (client) await client.close();
  }
}
