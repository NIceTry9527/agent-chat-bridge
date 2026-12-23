import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { parseRegistry } from '../engine/registry.mjs';
import * as sample from '../adapters/sample-json.mjs';
import { withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ root, cfg, read, run, bad, load, p }) => {
  const manifest = path.join(root, 'agents.json');
  const doc = JSON.parse(fs.readFileSync(manifest, 'utf8'));
  const extension = doc.agents.find((a) => a.id === 'sample-json');
  const agents = [...parseRegistry(doc).keys()];
  assert.equal(agents.length, 5);
  assert.equal(bad('catalog', extension.id, 'pi').issues[0], 'BAD_SOURCE');
  assert.equal(bad('catalog', 'pi', extension.id).issues[0], 'BAD_TARGET');
  for (const invalid of [
    { ...extension, module: '../other.mjs' },
    { ...extension, auto: 'true' },
    { ...extension, id: 'codexall' },
    { ...extension, id: 'bad id' },
    doc.agents[0],
  ]) {
    assert.throws(() => parseRegistry({ ...doc, agents: [...doc.agents.slice(0, 5), invalid] }));
  }
  extension.enabled = true;
  fs.writeFileSync(manifest, JSON.stringify(doc));
  fs.mkdirSync(path.join(root, 'adapters'), { recursive: true });
  fs.copyFileSync(
    path.resolve(import.meta.dirname, '../adapters', extension.module),
    path.join(root, 'adapters', extension.module),
  );
  const id = extension.id;
  assert.equal(bad('auto', id, 'on').issues[0], 'MANUAL_ONLY');
  fs.writeFileSync(p('modes.json'), JSON.stringify({ [id]: true }));
  assert.deepEqual(run('status').automatic, []);
  const { identity } = await load('sources');
  const { digest } = await load('rollouts');
  const created = Date.now() - 120000;
  const context = { id: randomUUID(), home: cfg.userHome, cwd: cfg.cwd };
  const secret = randomUUID();
  const conversation = {
    created,
    title: 'Demo',
    turns: [
      { text: 'Test token=' + secret, answer: ['First line', 'Second line'], time: created, last: created },
    ],
  };
  const { file } = sample.write(conversation, context);
  assert.throws(() => sample.write(conversation, context), { code: 'EEXIST' });
  fs.utimesSync(file, new Date(created), new Date(created));
  const sourceDigest = digest(fs.readFileSync(file));
  const key = identity(id, context.id);
  fs.writeFileSync(p('settings.json'), JSON.stringify({ ...cfg, createProject: false }));
  assert.deepEqual(bad('select', id, key, 'codex').issues, ['PROJECT_UNAVAILABLE']);
  assert.equal(fs.existsSync(path.join(cfg.home, 'sessions')), false);
  fs.writeFileSync(p('settings.json'), JSON.stringify(cfg));
  fs.rmdirSync(cfg.base); // Empty synthetic directory created by the fixture.
  assert.deepEqual(bad('select', id, key, 'dsh').issues, ['DSH_BASE_UNAVAILABLE']);
  fs.mkdirSync(cfg.base);
  for (const other of agents) {
    assert.ok(run('catalog', id, other).items.find((item) => item.key === key)?.selectable);
    const forward = run('select', id, key, other);
    assert.equal(forward.verified, 1);
    assert.equal(run('select', id, key, other).unchanged, 1);
    const targetId = other === 'codex' ? read('state').rows[key].id : forward.results[0].id;
    const reverseKey = identity(other, targetId);
    assert.ok(run('catalog', other, id).items.find((item) => item.key === reverseKey)?.selectable);
    const reverse = run('select', other, reverseKey, id);
    assert.equal(reverse.verified, 1);
    assert.equal(run('select', other, reverseKey, id).unchanged, 1);
    const text = fs.readFileSync(reverse.results[0].file, 'utf8');
    assert.ok(!text.includes(secret));
    assert.ok(text.includes('已隐去凭据'));
    assert.equal(JSON.parse(text).turns[0].answer.join('\n\n'), 'First line\n\nSecond line');
    assert.ok(!JSON.stringify(read('state')).includes(secret));
  }
  assert.equal(digest(fs.readFileSync(file)), sourceDigest);
  extension.enabled = false;
  fs.writeFileSync(manifest, JSON.stringify(doc));
  assert.equal(bad('catalog', id, 'pi').issues[0], 'BAD_SOURCE');
  console.log('PASS 10/10 extension routes, redaction, deduplication, invalid and disabled entries');
});
