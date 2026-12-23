// Native DSH v4. Only create a new, completed root conversation on explicit transfer.
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants, zstdCompressSync } from 'node:zlib';
import { redact, collect, signature } from './rollouts.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const timeOk = (t) => Number.isSafeInteger(t) && t > 0 && t < 253402300800000;
function fail(code) {
  throw Object.assign(new Error(code), { code });
}

function checkDirectory(base) {
  if (!path.isAbsolute(base) || path.resolve(base) === path.parse(base).root) fail('BAD_DSH_PATH');
  for (let p = path.resolve(base); p !== path.dirname(p); p = path.dirname(p)) {
    const s = fs.lstatSync(p);
    if (s.isSymbolicLink() || !s.isDirectory()) fail('BAD_DSH_PATH');
  }
}

function frame(text) {
  return zstdCompressSync(Buffer.from(text), { params: { [constants.ZSTD_c_checksumFlag]: 1 } });
}

function makeLog(c, cwd, id, now) {
  if (!c?.turns?.length || !Array.isArray(c.turns) || !timeOk(now)) fail('BAD_TRANSCRIPT');
  const start = timeOk(c.created) ? Math.min(c.created, now) : now;
  const h = {
    type: 'session',
    version: 4,
    id,
    createdAt: start,
    cwd,
    isSeeded: false,
    delegationDepth: 0,
    agentPreset: 'cordis',
  };
  const frames = [frame(JSON.stringify(h) + '\n')]; // DSH reads the header frame alone on list().
  let seq = 0,
    time = start,
    block = '',
    bytes = 0;
  const stats = { redactions: 0 };
  function clean(s) {
    if (typeof s !== 'string' || !s.trim()) fail('BAD_TRANSCRIPT');
    return redact(
      s
        .replace(/\r\n/g, '\n')
        .replace(/\u0000/g, '')
        .trim(),
      stats,
    );
  }
  function push(type, data, append = false) {
    const line =
      JSON.stringify({ type, seq: seq++, time, data, ...(append ? { surfaceOp: 'append' } : {}) }) + '\n';
    const size = Buffer.byteLength(line);
    if (size > 64 * 1024 * 1024) fail('DSH_MESSAGE_TOO_LARGE');
    if (bytes && bytes + size > 1024 * 1024) {
      frames.push(frame(block));
      block = '';
      bytes = 0;
    }
    block += line;
    bytes += size;
  }
  for (const [i, t] of c.turns.entries()) {
    if (!Array.isArray(t?.answer)) fail('BAD_TRANSCRIPT');
    const turn = i + 1;
    if (timeOk(t.time)) time = Math.max(time, Math.min(t.time, now));
    push('turn/start', { turn });
    for (let step = 1; step <= Math.max(1, t.answer.length); step++) {
      push('step/start', { turn, step });
      // Empty prompt head matches the official v2→v3 migration for imported text.
      if (turn === 1 && step === 1)
        push(
          'system/message',
          {
            turn,
            step,
            message: {
              id: randomUUID(),
              role: 'system',
              source: { kind: 'system-prompt' },
              content: [],
            },
          },
          true,
        );
      if (step === 1)
        push(
          'user/message',
          {
            id: randomUUID(),
            role: 'user',
            source: { kind: 'user' },
            content: [{ type: 'text', text: clean(t.text) }],
          },
          true,
        );
      if (timeOk(t.last)) time = Math.max(time, Math.min(t.last, now));
      if (t.answer.length)
        push(
          'assistant/message',
          {
            turn,
            step,
            stream: [],
            message: {
              id: randomUUID(),
              role: 'assistant',
              source: { kind: 'model', provider: 'imported', model: 'unknown' },
              content: [{ type: 'text', text: clean(t.answer[step - 1]) }],
            },
          },
          true,
        );
      push('step/end', { turn, step });
    }
    push('turn/end', { turn, reason: { kind: 'completed' } });
  }
  const title = clean(c.title || c.turns[0].text)
    .replace(/\s+/gu, ' ')
    .slice(0, 120);
  push('session/title', { title, messageSeqs: [], source: { kind: 'user' } });
  frames.push(frame(block));
  return Buffer.concat(frames);
}

export async function writeDsh(c, { base, cwd, id, now = Date.now() }) {
  if (typeof id !== 'string' || !uuid.test(id) || !path.isAbsolute(cwd)) fail('BAD_DSH_TARGET');
  checkDirectory(base);
  const dir = path.join(base, id);
  const file = path.join(dir, 'session.v4.jsonl.zstd');
  const temp = path.join(base, '.transfer-' + randomUUID() + '.tmp');
  const data = makeLog(c, cwd, id, now);
  const fd = fs.openSync(temp, 'wx', 0o600);
  try {
    try {
      fs.writeFileSync(fd, data);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    const restored = collect(temp);
    if (!restored || restored.id !== id || signature(restored) !== signature(c)) fail('DSH_READBACK_FAILED');
    // The directory and the final name are both exclusive. A reader sees either
    // no canonical generation or the entire verified file, never a partial log.
    fs.mkdirSync(dir, { mode: 0o700 });
    try {
      fs.linkSync(temp, file);
    } catch (error) {
      try {
        fs.rmdirSync(dir);
      } catch {} // Only the empty directory just created.
      throw error;
    }
    return { file };
  } finally {
    fs.unlinkSync(temp);
  }
}
