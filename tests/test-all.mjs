import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { zstdCompressSync } from 'node:zlib';
import { until, withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ cfg, load, run, read, withRpc, startWatcher }) => {
  const { externalRoots } = await load('agent-read');
  const { digest, relativeFile } = await load('rollouts');
  const { identity } = await load('sources');
  const { home, base, cwd, userHome } = cfg;
  const ids = [randomUUID(), randomUUID()]; // Same two IDs in all four formats.
  const sources = ['dsh', 'claude', 'pi', 'gemini'];
  const hashes = new Map();
  const time = Date.now() - 120000;
  const iso = (t) => new Date(t).toISOString();

  function records(source, idx, n = 1) {
    const id = ids[idx];
    const dir = source === 'dsh' ? path.join(base, id) : externalRoots(source, cwd, userHome)[0];
    fs.mkdirSync(dir, { recursive: true });
    const name =
      source === 'dsh' ? 'session.v4.jsonl.zstd' : (source === 'gemini' ? 'session-' : '') + id + '.jsonl';
    const file = path.join(dir, name);
    const items = [];
    if (n === 1) {
      if (source === 'dsh')
        items.push({ version: 4, type: 'session', createdAt: time, cwd, id, delegationDepth: 0 });
      if (source === 'gemini')
        items.push({ sessionId: id, projectHash: digest(cwd), kind: 'main', startTime: iso(time) });
      if (source === 'pi') items.push({ id, type: 'session', version: 3, timestamp: iso(time), cwd });
    }
    const t = time + n * 10000;
    if (source === 'dsh') items.push({ type: 'turn/start', time: t });
    for (const [i, role] of ['user', 'assistant'].entries()) {
      const timestamp = iso(t + i * 1024);
      const content = [{ type: 'text', text: [source, '演示', role, n, idx].join(' ') }];
      if (source === 'dsh')
        items.push({
          time: t + i * 1024,
          type: role + '/message',
          data: role === 'user' ? { source: { kind: 'user' }, content } : { message: { content } },
        });
      if (source === 'claude')
        items.push({
          uuid: randomUUID(),
          type: role,
          sessionId: id,
          cwd,
          timestamp,
          message: { role, content },
        });
      if (source === 'pi') items.push({ type: 'message', timestamp, message: { role, content } });
      if (source === 'gemini')
        items.push({ id: randomUUID(), type: role === 'user' ? 'user' : 'gemini', timestamp, content });
    }
    if (source === 'dsh') items.push({ type: 'turn/end', time: t + 2048 });
    for (const item of items) {
      const bytes = Buffer.from(JSON.stringify(item) + '\n');
      fs.appendFileSync(file, source === 'dsh' ? zstdCompressSync(bytes) : bytes);
    }
    const old = (Date.now() - 30000) / 1000;
    fs.utimesSync(file, old, old);
    hashes.set(file, digest(fs.readFileSync(file)));
  }
  for (const source of sources) for (const i of [0, 1]) records(source, i);
  assert.deepEqual(run('status').automatic, []);
  assert.equal(run('watch').tracked, 0);
  const selected = {};
  for (const source of sources) {
    let list = run('catalog', source);
    assert.equal(list.automatic, false);
    assert.equal(list.items.length, 2);
    assert.ok(list.items.every((x) => x.status === 'new' && x.selectable));
    const key = identity(source, ids[0]);
    assert.ok(list.items.some((x) => x.key === key));
    selected[source] = key;
    const result = run('select', source, key);
    assert.equal(result.grouped, 1);
    assert.equal(result.created, 1);
    assert.equal(result.verified, 1);
    list = run('catalog', source);
    assert.equal(list.items.filter((x) => x.status === 'new').length, 1);
    assert.equal(list.items.find((x) => x.key === key).status, 'synced');
    assert.equal(run('select', source, key).unchanged, 1);
    console.log('PASS selection, catalog, deduplication and section for', source);
  }
  assert.equal(new Set(Object.values(selected)).size, 4);
  assert.equal(run('verify').inSection, 4);
  const state = read('state');
  assert.equal(Object.keys(state.groups).length, 4);
  const id = state.rows[selected.dsh].id;
  const dest = path.join(home, relativeFile(time, id));
  fs.appendFileSync(
    dest,
    JSON.stringify({
      timestamp: iso(time + 18000),
      type: 'event_msg',
      payload: { type: 'thread_settings_applied', thread_id: id, thread_settings: {} },
    }) + '\n',
  );
  const original = fs.readFileSync(dest);
  for (const source of sources) {
    records(source, 0, 2);
    const list = run('catalog', source);
    assert.equal(list.items.find((x) => x.key === selected[source]).status, 'changed');
    const update = run('select', source, selected[source]);
    assert.equal(update.appended, 1);
    assert.equal(update.created, 0);
  }
  assert.deepEqual(fs.readFileSync(dest).subarray(0, original.length), original);
  assert.equal(run('verify').verified, 4);
  await withRpc((ask) => ask('thread/section/move', { threadId: id, sectionId: null }));
  assert.equal(run('organize').grouped, 0);
  assert.equal(run('verify').inSection, 3);
  console.log('PASS distinct source IDs, settings preservation and manual section changes');

  const monitor = () => read('watcher');
  const status = () => read('status');
  startWatcher();
  await until('manual mode stays idle', () => monitor().watching === false && monitor().scans === 0);
  assert.equal(run('auto', 'pi', 'on').automatic, true);
  await until(
    'Pi alone starts listening',
    () => monitor().listening.join() === 'pi' && monitor().scans > 0 && status().bySource?.pi === 2,
  );
  assert.deepEqual(status().bySource, { dsh: 1, claude: 1, pi: 2, gemini: 1 });
  records('pi', 0, 3);
  await until(
    'automatic Pi file append',
    () => monitor().reason === 'file' && status().appended === 1 && !monitor().scanning,
  );
  assert.equal(run('auto', 'pi', 'off').automatic, false);
  await until('manual mode detaches', () => !monitor().watching);
  const scans = monitor().scans;
  records('pi', 1, 4);
  await sleep(1200);
  assert.equal(monitor().scans, scans);
  run('auto', 'dsh', 'on');
  await until(
    'DSH alone starts listening',
    () => monitor().listening.join() === 'dsh' && status().bySource?.dsh === 2 && !monitor().scanning,
  );
  assert.deepEqual(status().bySource, { dsh: 2, claude: 1, pi: 2, gemini: 1 });
  for (const [file, hash] of hashes) assert.equal(digest(fs.readFileSync(file)), hash);
  assert.equal(run('verify').verified, 6);
});
console.log('PASS manual defaults, independent listeners, source integrity and final readback');
