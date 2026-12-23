// Export only public conversation items. Never resume a thread or send a turn.
import fs from 'node:fs';
import path from 'node:path';
import { digest, redact } from './rollouts.mjs';
import { config, iso, same, fault } from './local.mjs';
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const safeTitle = (s) =>
  redact(String(s), { redactions: 0 })
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120);
const stamp = (s) => s.size + ':' + s.mtimeMs;
function inspect(t, all) {
  if (
    !uuid.test(t.id) ||
    !t.cwd ||
    !t.path ||
    t.parentThreadId ||
    t.attachedToThreadId ||
    t.ephemeral ||
    t.agentRole ||
    t.agentNickname
  )
    return;
  if (
    !['cli', 'vscode', 'appServer'].includes(t.source) ||
    /^(?:automation|subagent|cron|scheduled)/i.test(t.threadSource ?? '')
  )
    return;
  if (!all && !same(t.cwd, config.cwd)) return;
  const file = fs.realpathSync.native(t.path),
    dir = fs.realpathSync.native(path.join(config.home, 'sessions'));
  const rel = path.relative(dir, file);
  if (
    !same(file, t.path) ||
    rel.startsWith('..') ||
    path.isAbsolute(rel) ||
    !path.basename(file).endsWith('-' + t.id + '.jsonl')
  )
    return;
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.nlink !== 1) return;
  const updated = Math.max(stat.mtimeMs, t.updatedAt * 1000),
    createdAt = t.createdAt * 1000;
  const prefix = same(t.cwd, config.cwd) ? '' : '[' + path.basename(t.cwd) + '] ';
  return {
    id: t.id,
    key: digest('codex\0' + t.id),
    source: 'codex',
    cwd: t.cwd,
    file,
    createdAt,
    updated,
    stamp: stamp(stat),
    quiet: t.status?.type !== 'active' && (config.test || Date.now() - stat.mtimeMs > 3500),
    title: safeTitle(prefix + (t.name || t.preview || 'Codex · ' + iso(createdAt).slice(0, 16))),
  };
}
export async function listCodex(ask, all, report) {
  const result = new Map();
  let cursor;
  do {
    const page = await ask('thread/list', {
      limit: 100,
      archived: false,
      useStateDbOnly: true,
      currentAccountOnly: true,
      modelProviders: [],
      cursor,
    });
    for (const t of page.data) {
      try {
        const e = inspect(t, all);
        if (e) result.set(e.id, e);
      } catch (err) {
        if (err.code !== 'ENOENT' && report.issues.length < 10) report.issues.push('CODEX_METADATA');
      }
    }
    cursor = page.nextCursor;
  } while (cursor);
  return [...result.values()];
}
export function convertCodex(e, turns) {
  const stats = { redactions: 0, attachments: 0, users: 0, assistant: 0, goals: 0 },
    out = [];
  const clean = (s) =>
    redact(
      String(s ?? '')
        .replace(/\r\n/g, '\n')
        .replace(/\0/g, '')
        .trim(),
      stats,
    );
  for (const turn of turns) {
    if (turn.status === 'inProgress') throw Error('in-progress');
    if (turn.status !== 'completed') continue;
    if (turn.itemsView && turn.itemsView !== 'full') throw fault('INCOMPLETE_HISTORY');
    const time = turn.startedAt ? turn.startedAt * 1000 : e.createdAt,
      last = Math.max(time, (turn.completedAt || 0) * 1000);
    let current;
    for (const item of turn.items) {
      if (item.type === 'userMessage') {
        const parts = [];
        for (const p of item.content) {
          if (p.type === 'text' && typeof p.text === 'string') parts.push(p.text);
          else if (['image', 'localImage', 'audio', 'localAudio', 'file'].includes(p.type)) {
            stats.attachments++;
            parts.push('[Codex 附件，原文件留在 Codex]');
          } else if (['mention', 'skill'].includes(p.type) && p.name) parts.push('[' + p.name + ']');
        }
        const text = clean(parts.join('\n'));
        if (!text) {
          current = null;
          continue;
        }
        current = { text, time, last, answer: [] };
        out.push(current);
        stats.users++;
      } else if (
        item.type === 'agentMessage' &&
        current &&
        [undefined, null, 'final_answer', 'partial_answer', 'finalAnswer', 'partialAnswer'].includes(
          item.phase,
        )
      ) {
        const answer = clean(item.text);
        if (answer) {
          current.answer.push(answer);
          stats.assistant++;
        }
      }
    }
  }
  if (!out.length) return null;
  return {
    id: e.id,
    title: 'Codex · ' + clean(e.title).slice(0, 108),
    created: e.createdAt,
    stats,
    turns: out,
  };
}
export async function collectCodex(ask, e) {
  if (!e.quiet) throw Error('source busy');
  const threadId = e.id;
  const t = (await ask('thread/read', { threadId, includeTurns: false })).thread;
  const now = inspect(t, true);
  if (!now || now.id !== e.id || !same(now.cwd, e.cwd) || !same(e.file, now.file))
    throw fault('SOURCE_MISMATCH');
  if (!now.quiet || now.stamp !== e.stamp) throw Error('source busy');
  const turns = [];
  let cursor;
  do {
    const page = await ask('thread/turns/list', {
      threadId,
      itemsView: 'full',
      limit: 15,
      sortDirection: 'asc',
      cursor,
    });
    turns.push(...page.data);
    cursor = page.nextCursor;
  } while (cursor);
  if (!turns.length && t.preview) throw fault('INCOMPLETE_HISTORY');
  if (stamp(fs.lstatSync(e.file)) !== e.stamp) throw Error('source busy');
  return convertCodex(e, turns);
}
