import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { zstdCompressSync } from 'node:zlib';
import { until, withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ cfg, p, read, run, startWatcher, withRpc }) => {
  const { base, cwd } = cfg;
  const sourceId = randomUUID();
  const source = path.join(base, sourceId, 'session.v4.jsonl.zstd');
  const now = Date.now() - 60000;
  function put(events) {
    for (const obj of events)
      fs.appendFileSync(source, zstdCompressSync(Buffer.from(JSON.stringify(obj) + '\n')));
    const t = (Date.now() - 8000) / 1000;
    fs.utimesSync(source, t, t);
  }
  function turn(n) {
    const time = now + n * 1000;
    return [
      { type: 'turn/start', time },
      {
        type: 'user/message',
        time,
        data: { source: { kind: 'user' }, content: [{ type: 'text', text: '演示 ' + n }] },
      },
      {
        type: 'assistant/message',
        time: time + 200,
        data: { message: { content: [{ type: 'text', text: '答复 ' + n }] } },
      },
      { type: 'turn/end', time: time + 500 },
    ];
  }
  const status = () => read('status');
  const health = () => read('watcher');
  fs.writeFileSync(p('modes.json'), JSON.stringify({ dsh: true }));
  // A malformed lock represents an interrupted worker without probing an unrelated PID.
  fs.writeFileSync(p('busy.json'), JSON.stringify({ pid: 0 }));
  const proc = startWatcher();
  await until(
    'initial scan after interrupted worker',
    () =>
      health().watching && health().scans === 1 && health().status === 'ok' && !fs.existsSync(p('busy.json')),
  );
  const also = startWatcher();
  await until('only one listener', () => also.exitCode === 0 && health().pid === proc.pid);
  fs.mkdirSync(path.dirname(source));
  put([
    { type: 'session', id: sourceId, createdAt: now, cwd, delegationDepth: 0, version: 4 },
    ...turn(1).slice(0, 2),
  ]);
  await until('defer unfinished response', () => status().pending === 1 && status().created === 0);
  put(turn(1).slice(2));
  await until(
    'file event creates one thread',
    () => status().created === 1 && status().verified === 1 && health().reason === 'file',
  );
  const first = Object.values(read('state').rows)[0];
  put(turn(2));
  await until(
    'append new turn',
    () => status().appended === 1 && status().verified === 1 && status().stats.users === 2,
  );
  assert.equal(Object.values(read('state').rows)[0].id, first.id);
  assert.equal(run('pause').paused, true);
  await until('pause releases directory', () => health().paused && !health().watching);
  const count = health().scans;
  put(turn(3));
  await sleep(1100);
  assert.equal(health().scans, count);
  assert.equal(status().stats.users, 2);
  fs.unlinkSync(p('paused'));
  await until('catch-up on resume', () => status().stats?.users === 3 && status().appended === 1);
  fs.writeFileSync(p('test-disabled'), '1');
  await until('disabled plugin stops watching', () => !health().pluginEnabled && !health().watching);
  put(turn(4));
  await sleep(800);
  assert.equal(status().stats.users, 3);
  fs.unlinkSync(p('test-disabled'));
  await until('re-enabled plugin catches up', () => status().stats?.users === 4 && !health().scanning);
  const last = health().scans;
  await until(
    'periodic scan without duplicates',
    () =>
      health().reason === 'periodic' &&
      health().scans > last &&
      status().unchanged === 1 &&
      status().created === 0,
  );
  assert.equal(run('verify').verified, 1);
  await withRpc((ask) => ask('thread/archive', { threadId: first.id }));
  put(turn(5));
  await until(
    'archived threads stay archived',
    () => status().skipped === 1 && status().tracked === 0 && status().created === 0,
  );
});
console.log('PASS listener ownership, deferred writes, pause, resume, periodic scans, archive and shutdown');
