import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ root, cfg, load }) => {
  const { writeDsh } = await load('dsh-write');
  const { events, enumerate, header } = await load('dsh-read');
  const { collect, signature } = await load('rollouts');
  const { base, cwd } = cfg;
  const id = randomUUID(),
    now = Date.now(),
    options = { base, cwd, id, now };
  const transcript = {
    id: randomUUID(),
    created: now - 5000,
    title: '来自 Codex · 测试对话',
    turns: [
      { text: '用户第一条\n第二行', answer: ['第一段', '第二段'], time: now - 4000, last: now - 3000 },
      { text: '追加', answer: [], time: now - 2000, last: now - 2000 },
      { text: '结尾', answer: ['对话结束。'], time: now - 1200, last: now - 300 },
    ],
  };
  const { file } = await writeDsh(transcript, options);
  assert.deepEqual(enumerate(base), [file]);
  const [h, ...rows] = events(file);
  assert.deepEqual(header(file), h);
  assert.equal(h.id, id);
  assert.equal(h.cwd, cwd);
  assert.equal(h.version, 4);
  assert.equal(h.delegationDepth, 0);
  assert.equal(collect(file).title, 'DSH · ' + transcript.title);
  assert.equal(signature(collect(file)), signature(transcript));
  assert.deepEqual(
    rows.map((e) => e.type),
    [
      'turn/start',
      'step/start',
      'system/message',
      'user/message',
      'assistant/message',
      'step/end',
      'step/start',
      'assistant/message',
      'step/end',
      'turn/end',
      'turn/start',
      'step/start',
      'user/message',
      'step/end',
      'turn/end',
      'turn/start',
      'step/start',
      'user/message',
      'assistant/message',
      'step/end',
      'turn/end',
      'session/title',
    ],
  );
  assert.deepEqual(
    rows.map((e) => e.seq),
    rows.map((_, i) => i),
  );
  assert.deepEqual(
    rows.map((e) => e.time),
    rows.map((e) => e.time).sort((a, b) => a - b),
  );
  assert.deepEqual(
    rows.filter((e) => e.type === 'step/start').map((e) => [e.data.turn, e.data.step]),
    [
      [1, 1],
      [1, 2],
      [2, 1],
      [3, 1],
    ],
  );
  assert.ok(rows.filter((e) => e.type === 'turn/end').every((e) => e.data.reason.kind === 'completed'));
  console.log('PASS synthetic DSH v4 header, title, event order, steps and transcript signature');

  // Append an independent mock follow-up as one Zstandard frame, then reopen.
  const followup = [
    ['turn/start', { turn: 4 }],
    ['step/start', { turn: 4, step: 1 }],
    [
      'user/message',
      {
        id: randomUUID(),
        role: 'user',
        source: { kind: 'user' },
        content: [{ type: 'text', text: '继续测试' }],
      },
    ],
    [
      'assistant/message',
      {
        turn: 4,
        step: 1,
        message: { id: randomUUID(), role: 'assistant', content: [{ type: 'text', text: '续写成功' }] },
      },
    ],
    ['step/end', { turn: 4, step: 1 }],
    ['turn/end', { turn: 4, reason: { kind: 'completed' } }],
  ].map(([type, data], i) => JSON.stringify({ type, data, seq: rows.length + i, time: now + i }));
  fs.appendFileSync(file, zstdCompressSync(Buffer.from(followup.join('\n') + '\n')));
  assert.equal([...events(file)].length, 1 + rows.length + followup.length);
  assert.equal(collect(file).turns.at(-1).answer[0], '续写成功');
  const raw = fs.readFileSync(file);
  await assert.rejects(writeDsh(transcript, options), { code: 'EEXIST' });
  assert.deepEqual(fs.readFileSync(file), raw);
  await assert.rejects(writeDsh(transcript, { ...options, id: '../escape' }), { code: 'BAD_DSH_TARGET' });
  const alias = path.join(root, 'alias');
  fs.symlinkSync(base, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(writeDsh(transcript, { ...options, base: alias, id: randomUUID() }), {
    code: 'BAD_DSH_PATH',
  });
  fs.unlinkSync(alias);
  assert.deepEqual(fs.readdirSync(base), [id]);
  console.log('PASS mock follow-up, duplicate ID, no overwrite, link rejection and staging cleanup');
});
