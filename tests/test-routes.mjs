import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ root, cfg, load, read, run, bad, withRpc }) => {
  const { writeDsh } = await load('dsh-write');
  const { writeExternal } = await load('external-write');
  const { digest, render, signature, relativeFile } = await load('rollouts');
  const { identity } = await load('sources');
  const { convertCodex } = await load('codex-read');
  const { home, userHome, base, cwd } = cfg;
  const other = path.join(root, 'another project');
  fs.mkdirSync(other);
  const sources = ['codex', 'claude', 'gemini', 'pi', 'dsh'];
  const keys = {},
    hashes = new Map(),
    records = {},
    now = Date.now() - 120000;
  const state = () => read('state');

  function sample(source, count = 2) {
    const turns = Array.from({ length: count }, (_, i) => ({
      text: (i === 1 ? '/goal ' : '') + '用户问题 ' + source + ' ' + i,
      answer: ['回答 ' + i, '换行答案 ' + i],
      time: now + i * 1000,
      last: now + i * 1000 + 900,
    }));
    return { id: randomUUID(), title: source + ' 模拟', turns, created: now };
  }
  function keep(file) {
    fs.utimesSync(file, new Date(now), new Date(now));
    hashes.set(file, digest(fs.readFileSync(file)));
  }
  function addCodex(c, project) {
    const file = path.join(home, relativeFile(c.created, c.id));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, render(c, c.id, { ...cfg, cwd: project }));
    keep(file);
  }
  const multi = sample('codexall', 18); // Exceed the 15-turn page size.
  addCodex(multi, other);
  for (const source of sources) {
    const c = sample(source);
    keys[source] = identity(source, c.id);
    records[source] = c;
    const opts = { id: c.id, now, cwd, base, home: userHome };
    if (source === 'codex') addCodex(c, cwd);
    else keep((await (source === 'dsh' ? writeDsh(c, opts) : writeExternal(source, c, opts))).file);
  }
  await withRpc(async (ask) => {
    for (const item of [records.codex, multi]) {
      await ask('thread/name/set', { threadId: item.id, name: item.title });
    }
  });
  const filtered = convertCodex({ title: '测试', id: 'test', createdAt: now }, [
    {
      status: 'completed',
      items: [
        {
          type: 'userMessage',
          content: [
            { type: 'text', text: 'api_key=mock-value' },
            { type: 'localImage', path: 'IGNORE' },
          ],
        },
        { type: 'reasoning', text: 'IGNORE' },
        { type: 'agentMessage', phase: 'commentary', text: 'IGNORE' },
        { type: 'agentMessage', phase: 'final_answer', text: '答案' },
      ],
    },
  ]);
  assert.equal(filtered.stats.redactions, 1);
  assert.equal(filtered.stats.attachments, 1);
  assert.doesNotMatch(JSON.stringify(filtered), /IGNORE|mock-value/);
  assert.throws(() => convertCodex({}, [{ status: 'inProgress' }]), /in-progress/);
  const multiKey = identity('codex', multi.id);
  const local = run('catalog', 'codex', 'claude');
  assert.equal(local.items.length, 1);
  assert.equal(local.items[0].key, keys.codex);
  assert.ok(
    run('catalog', 'codexall', 'gemini').items.some(
      (x) => x.key === multiKey && x.title.includes('another project'),
    ),
  );
  assert.deepEqual(bad('select', 'codex', multiKey, 'gemini').issues, ['SELECTION_CHANGED']);
  const cross = run('select', 'codexall', multiKey, 'gemini');
  assert.equal(cross.created, 1);
  const crossKey = identity('gemini', cross.results[0].id);
  assert.equal(state().transfers[crossKey].signature, signature(multi));
  console.log('PASS project scope, pagination, role filtering, redaction and attachments');

  for (const source of sources) {
    for (const target of sources) {
      if (source === target) {
        assert.deepEqual(bad('catalog', source, target).issues, ['BAD_TARGET']);
        continue;
      }
      const item = () => run('catalog', source, target).items.find((x) => x.key === keys[source]);
      assert.ok(item()?.selectable, source + ' -> ' + target);
      const result = run('select', source, keys[source], target);
      assert.equal(result.created, 1);
      assert.equal(result.verified, 1);
      assert.equal(result.pending, 0);
      const row =
        target === 'codex'
          ? state().rows[keys[source]]
          : state().transfers[identity(target, result.results[0].id)];
      assert.equal(row.signature, signature(records[source]));
      if (target !== 'codex') {
        assert.ok(fs.existsSync(result.results[0].file));
        assert.ok(result.results[0].resume);
      }
      const twice = run('select', source, keys[source], target);
      assert.equal(twice.unchanged, 1);
      assert.equal(twice.created, 0);
      if (target !== 'codex') assert.equal(twice.results[0].id, result.results[0].id);
      assert.equal(item().status, 'synced');
      console.log('PASS', source, '->', target, 'readback and deduplication');
    }
  }
  for (const source of sources.slice(1)) run('auto', source, 'on');
  const watch = run('watch');
  assert.equal(watch.created, 0);
  assert.equal(watch.tracked, 4);
  assert.equal(watch.skipped, 17);
  assert.equal(run('verify').verified, 4);
  assert.equal(run('select', 'gemini', crossKey, 'codex').verified, 1);
  assert.equal(run('watch').created, 0);
  for (const [file, hash] of hashes) assert.equal(digest(fs.readFileSync(file)), hash);
  console.log('PASS 20 routes, automatic echo prevention, explicit return and source integrity');
});
