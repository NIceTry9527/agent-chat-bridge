import path from 'node:path';
import { createHash } from 'node:crypto';
import { events } from './dsh-read.mjs';
export const digest = (v) => createHash('sha256').update(v).digest('hex');
export const uid = (v) =>
  digest(v)
    .slice(0, 32)
    .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12})$/, '$1-$2-5$3-8$4-$5');
const iso = (t) => new Date(t).toISOString();
const fold = (s) => s.replace(/\r\n/g, '\n').replace(/\0/g, '').trim();
// Keep secrets out of the local copies. The DSH source is never rewritten.
export function redact(text, stats) {
  const mask = () => {
    stats.redactions++;
    return '[已隐去凭据]';
  };
  return text
    .replace(
      /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY-----[\s\S]*?-----END (?:[A-Z0-9]+ )*PRIVATE KEY-----/g,
      mask,
    )
    .replace(
      /\b(?:sk-[\w-]{15,}|gh[opsur]_[\w-]{22,}|github_pat_[\w-]{20,}|AIza[\w-]{32,}|xox[baprs]-[\w-]{12,}|AKIA[A-Z0-9]{16}|eyJ[\w-]+\.[\w-]{10,}\.[\w-]{10,})\b/g,
      mask,
    )
    .replace(/(\b(?:bearer|basic)\s+)[\w.~+\/-]{14,}={0,3}/gi, (_, p) => p + mask())
    .replace(
      /((?:\b(?:[\w-]*api[_-]?key|authorization|access[_-]?token|refresh[_-]?token|[\w-]*password|secret[_-]?key|client[_-]?secret|token)\b|密钥|密码)["']?\s*[:=：]\s*["']?)(?!\[已隐去)[^\s'",，；;\x60\]}]{6,}/gi,
      (_, p) => p + mask(),
    )
    .replace(/(https?:\/\/)[^\s\/@:]+:[^\s\/@]+@/gi, (_, p) => p + mask() + '@');
}
export function collect(file) {
  let title = '',
    h,
    open = false,
    seen = 0,
    turns = [],
    turn = null,
    stats = { redactions: 0, attachments: 0, users: 0, assistant: 0, goals: 0 };
  const clean = (s) => redact(fold(s), stats);
  function add(text, time, goal = false) {
    if (!text) return;
    turn = { time, text, answer: [], last: time };
    turns.push(turn);
    if (goal) stats.goals++;
    else stats.users++;
  }
  for (const e of events(file)) {
    if (!h) {
      h = e;
      continue;
    }
    const d = e.data ?? {},
      time = Number.isFinite(e.time) ? e.time : h.createdAt;
    if (e.type === 'session/title' && typeof d.title === 'string') title = d.title;
    if (e.type === 'turn/start') open = true;
    if (e.type === 'turn/end') open = false;
    if (
      e.type === 'goal/change' &&
      ['create', 'edit'].includes(d.operation) &&
      typeof d.goal?.objective === 'string'
    ) {
      add(clean('/goal ' + d.goal.objective), time, true);
      continue;
    }
    if (e.type === 'user/message' && d.source?.kind === 'user') {
      seen++;
      let texts = [];
      for (const c of d.content ?? []) {
        if (c.type === 'text' && typeof c.text === 'string') texts.push(c.text);
        if (c.type === 'image' || c.type === 'file') {
          stats.attachments++;
          const label = path
            .basename(String(c.attachment?.name ?? ''))
            .replace(/[\r\n]/g, ' ')
            .slice(0, 120);
          texts.push(
            '[DSH ' +
              (c.type === 'image' ? '图片' : '附件') +
              (label ? ' ' + label : '') +
              '，原文件留在 DSH]',
          );
        }
      }
      add(clean(texts.join('\n')), time);
      continue;
    }
    if (e.type === 'assistant/message' && turn) {
      const text = clean(
        (d.message?.content ?? d.content ?? [])
          .filter((b) => b.type === 'text' && typeof b.text === 'string')
          .map((b) => b.text)
          .join(''),
      );
      if (text) {
        turn.answer.push(text);
        turn.last = time;
        stats.assistant++;
      }
    }
  }
  if (!seen && !stats.goals) return null;
  if (open) throw Error('in-progress');
  if (!turns.length || stats.users !== seen) throw Error('unhandled-message');
  return {
    turns,
    stats,
    created: h.createdAt,
    id: h.id,
    title:
      'DSH · ' +
      (clean(title).replace(/\s+/g, ' ').slice(0, 92) || iso(h.createdAt).slice(0, 16).replace('T', ' ')),
  };
}
export function render(c, threadId, config) {
  const lines = [];
  function write(time, type, payload) {
    lines.push(JSON.stringify({ timestamp: iso(time), ordinal: lines.length, type, payload }));
  }
  const start = c.created;
  write(start, 'session_meta', {
    id: threadId,
    session_id: threadId,
    timestamp: iso(start),
    cwd: config.cwd,
    originator: 'agent_chat_bridge',
    cli_version: config.version,
    source: 'vscode',
    thread_source: 'user',
    model_provider: config.provider,
    history_mode: 'legacy',
  });
  for (const [i, t] of c.turns.entries()) {
    const tid = uid(threadId + ' turn ' + i),
      t0 = t.time,
      t1 = Math.max(t.last, t0),
      a = t.answer.join('\n\n'),
      started_at = Math.floor(t0 / 1000);
    write(t0, 'event_msg', {
      type: 'task_started',
      turn_id: tid,
      started_at,
      collaboration_mode_kind: 'default',
    });
    write(t0, 'response_item', {
      type: 'message',
      id: 'msg_' + uid(tid + ' user'),
      role: 'user',
      content: [{ type: 'input_text', text: t.text }],
      internal_chat_message_metadata_passthrough: { turn_id: tid },
    });
    write(t0, 'event_msg', {
      type: 'user_message',
      client_id: uid(tid + 'client'),
      message: t.text,
      images: [],
      local_images: [],
      audio: [],
      local_audio: [],
      text_elements: [],
    });
    if (a) {
      write(t1, 'response_item', {
        type: 'message',
        id: 'msg_' + uid(tid + ' assistant'),
        role: 'assistant',
        content: [{ type: 'output_text', text: a }],
        phase: 'final_answer',
        internal_chat_message_metadata_passthrough: { turn_id: tid },
      });
      write(t1, 'event_msg', {
        type: 'agent_message',
        message: a,
        phase: 'final_answer',
        memory_citation: null,
      });
    }
    write(t1, 'event_msg', {
      type: 'task_complete',
      turn_id: tid,
      last_agent_message: a || null,
      started_at,
      completed_at: Math.floor(t1 / 1000),
    });
  }
  return lines.join('\n') + '\n';
}
export function relativeFile(created, id) {
  const ts = iso(created).slice(0, 19).replaceAll(':', '-');
  return path.join('sessions', ...ts.slice(0, 10).split('-'), 'rollout-' + ts + '-' + id + '.jsonl');
}
export function signature(c) {
  return digest(
    JSON.stringify(
      c.turns.flatMap((t) => [
        ['userMessage', t.text],
        ...(t.answer.length ? [['agentMessage', t.answer.join('\n\n')]] : []),
      ]),
    ),
  );
}
export function readSignature(t) {
  const values = t.turns.flatMap((turn) =>
    turn.items.flatMap((item) =>
      item.type === 'userMessage'
        ? [
            [
              item.type,
              item.content
                .filter((c) => c.type === 'text')
                .map((c) => c.text)
                .join(''),
            ],
          ]
        : item.type === 'agentMessage'
          ? [[item.type, item.text]]
          : [],
    ),
  );
  return digest(JSON.stringify(values));
}
