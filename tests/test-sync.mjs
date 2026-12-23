import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { zstdCompressSync } from 'node:zlib';
import { withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ cfg, run }) => {
  const { base, cwd, home } = cfg;
  const createdAt = Date.now() - 120000;
  let index = 0;
  function append(file, data) {
    fs.appendFileSync(file, zstdCompressSync(Buffer.from(JSON.stringify(data) + '\n')));
  }
  function create(depth = 0) {
    const id = randomUUID(),
      dir = path.join(base, id);
    fs.mkdirSync(dir);
    const file = path.join(dir, 'session.v4.jsonl.zstd');
    append(file, { type: 'session', id, version: 4, createdAt, cwd, delegationDepth: depth });
    return file;
  }
  function add(file, answer = true) {
    const time = createdAt + ++index * 1000;
    append(file, { type: 'turn/start', time });
    append(file, {
      type: 'user/message',
      time,
      data: {
        source: { kind: 'user' },
        content: [
          { type: 'text', text: '演示 ' + index },
          { type: 'image', attachment: { name: 'demo.png' } },
        ],
      },
    });
    if (answer)
      append(file, {
        type: 'assistant/message',
        time,
        data: {
          message: {
            content: [
              { type: 'reasoning', text: 'omit-me' },
              { type: 'text', text: '回答 ' + index + ' api_key=redaction-test' },
              { type: 'tool-call', text: 'omit-me' },
            ],
          },
        },
      });
    append(file, { type: 'turn/end', time });
  }
  const original = create();
  add(original);
  add(original);
  add(create(1));
  add(create(), false);
  create();
  const initial = run('sync', 'dsh');
  assert.equal(initial.created, 2);
  assert.equal(initial.subagents, 1);
  assert.equal(initial.stats.attachments, 3);
  assert.equal(initial.stats.redactions, 2);
  assert.equal(run('verify').verified, 2);
  assert.equal(run('sync', 'dsh').created, 0);
  add(original);
  assert.equal(run('sync', 'dsh').appended, 1);
  assert.equal(run('verify').verified, 2);
  const sessions = path.join(home, 'sessions');
  const files = fs
    .readdirSync(sessions, { recursive: true })
    .filter((name) => name.endsWith('.jsonl'))
    .map((name) => path.join(sessions, name));
  assert.equal(files.length, 2);
  for (const file of files) {
    const text = fs.readFileSync(file, 'utf8');
    assert.doesNotMatch(text, /omit-me|redaction-test/);
    assert.match(text, /demo\.png/);
    fs.appendFileSync(file, '\n');
  }
  const changed = files.map((file) => fs.readFileSync(file));
  add(original);
  assert.equal(run('sync', 'dsh').branched, 1);
  for (const [i, file] of files.entries()) assert.deepEqual(fs.readFileSync(file), changed[i]);
  console.log('PASS sync, redaction, attachment placeholders, append and divergence branching');
});
