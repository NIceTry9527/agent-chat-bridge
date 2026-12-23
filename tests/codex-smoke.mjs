// Optional: use only a specified local client and an empty, temporary Codex home.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { withFixture } from './helpers/fixture.mjs';

const exe = process.argv[2];
assert.ok(exe && path.isAbsolute(exe) && fs.statSync(exe).isFile(), 'Supply an absolute path to codex.exe');
await withFixture(async ({ cfg, p, load, run, read }) => {
  const { writeDsh } = await load('dsh-write');
  const { identity } = await load('sources');
  fs.writeFileSync(p('settings.json'), JSON.stringify({ ...cfg, exe, version: '3.1.0' }));
  fs.writeFileSync(
    path.join(cfg.home, 'config.toml'),
    [
      'model_provider="fixture"',
      '[model_providers.fixture]',
      'name="fixture"',
      'base_url="http://127.0.0.1:1/v1"',
      'wire_api="responses"',
      '',
    ].join('\n'),
  );
  const id = randomUUID(),
    created = Date.now() - 60000;
  const c = {
    id,
    created,
    title: 'Reading list',
    turns: [{ text: 'Demo task', time: created, last: created, answer: ['Demo response'] }],
  };
  const { file } = await writeDsh(c, { id, now: created, cwd: cfg.cwd, base: cfg.base });
  fs.utimesSync(file, new Date(created), new Date(created));
  const key = identity('dsh', id);
  assert.equal(run('select', 'dsh', key, 'codex').verified, 1);
  assert.equal(run('verify').verified, 1);
  const row = read('state').rows[key];
  assert.ok(row.assignedSection);
  const outgoing = identity('codex', row.id);
  for (const target of ['claude', 'gemini', 'pi', 'dsh']) {
    const result = run('select', 'codex', outgoing, target);
    assert.equal(result.verified, 1, JSON.stringify(result.issues));
    assert.equal(run('select', 'codex', outgoing, target).unchanged, 1);
  }
  console.log('PASS isolated Codex import, section, readback and export to all four other targets');
});
