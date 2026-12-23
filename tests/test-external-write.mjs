import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { withFixture } from './helpers/fixture.mjs';

await withFixture(async ({ root, cfg, load }) => {
  const { writeExternal } = await load('external-write');
  const { listExternal, collectExternal } = await load('agent-read');
  const { signature } = await load('rollouts');
  const cwd = path.join(root, '测试 项目', 'project'),
    home = cfg.userHome;
  fs.mkdirSync(cwd, { recursive: true });
  const now = Date.now(),
    created = now - 120000;
  const turns = ['你好\nhello', '这是导入内容吗？'].map((text, i) => ({
    text,
    time: created + i * 3000,
    last: created + i * 3000 + 2000,
    answer: ['第一段', '第二段'],
  }));
  const c = { id: randomUUID(), title: 'Codex · 检查迁移', created, turns };
  const agents = ['claude', 'gemini', 'pi'];
  async function check(target, transcript = c, options = {}) {
    const opts = { cwd, home, now, id: randomUUID(), ...options };
    const { file } = await writeExternal(target, transcript, opts);
    assert.ok(file.startsWith(home + path.sep));
    const entry = listExternal(target, opts.cwd, home).find((e) => e.id === opts.id);
    assert.equal(entry?.file, file);
    const read = collectExternal(entry);
    assert.equal(signature(read), signature(transcript), target);
    assert.ok(read.title.includes(transcript.title));
    const raw = fs.readFileSync(file, 'utf8');
    await assert.rejects(
      writeExternal(target, { ...transcript, title: '冲突', created: created + 86400000 }, opts),
      { code: 'EEXIST' },
    );
    assert.equal(fs.readFileSync(file, 'utf8'), raw);
    return { file, read };
  }
  for (const agent of agents) {
    const { file, read } = await check(agent);
    const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse);
    if (agent === 'pi') assert.equal(rows[0].version, 3);
    if (agent === 'gemini') assert.equal(rows[0].kind, 'main');
    if (agent === 'claude') assert.equal(rows[0].parentUuid, null);
    for (const second of agents) if (second !== agent) await check(second, read);
    console.log('PASS', agent, 'round-trip, stable ID, no overwrite and two outbound conversions');
  }
  const alien = path.join(root, 'different', 'project');
  fs.mkdirSync(alien, { recursive: true });
  const alt = await check('gemini', c, { cwd: alien });
  assert.equal(path.basename(path.resolve(alt.file, '../..')), 'project-1');
  const registry = path.join(home, '.gemini', 'projects.json');
  const third = path.join(root, 'managed');
  fs.mkdirSync(third);
  const config = JSON.stringify({ projects: { [third]: 'managed-76' } });
  fs.writeFileSync(registry, config);
  const managed = await check('gemini', c, { cwd: third });
  assert.equal(path.basename(path.resolve(managed.file, '../..')), 'managed-76');
  assert.equal(fs.readFileSync(registry, 'utf8'), config);
  fs.writeFileSync(registry, JSON.stringify({ projects: { [third]: 'project' } }));
  await assert.rejects(writeExternal('gemini', c, { cwd: third, home, id: randomUUID(), now }), {
    code: 'GEMINI_PROJECT_CONFLICT',
  });
  fs.writeFileSync(registry, config);
  console.log('PASS Gemini registry, duplicate folder names and conflicting owner');
  const collision = randomUUID().slice(0, -1) + '1';
  const first = await check('gemini', c, { id: collision });
  const second = await check('gemini', c, { id: collision.slice(0, -1) + '2' });
  assert.notEqual(first.file, second.file);
  const blank = path.join(root, 'empty');
  fs.mkdirSync(blank);
  const otherHome = path.join(root, 'another-home');
  fs.mkdirSync(otherHome);
  const alias = path.join(otherHome, '.pi');
  fs.symlinkSync(blank, alias, process.platform === 'win32' ? 'junction' : 'dir');
  await assert.rejects(writeExternal('pi', c, { cwd, home: otherHome, id: randomUUID(), now }), {
    code: 'BAD_TARGET_PATH',
  });
  assert.deepEqual(fs.readdirSync(blank), []);
  fs.unlinkSync(alias);
  await assert.rejects(writeExternal('claude', c, { cwd, home, id: '../../outside', now }), {
    code: 'BAD_TARGET',
  });
  console.log('PASS Gemini name collision and unsafe paths');
  for (const agent of agents) {
    const special = [
      '/goal 保留这个目标',
      '? 测试',
      '\u2060原文',
      '<session_context>hello',
      '<hook_context>hello',
      '用户未收到回复',
    ];
    const inputs = special.map((text, i) => ({
      text,
      time: created + 4000 * i,
      last: created + 4000 * i + 1000,
      answer: i === special.length - 1 ? [] : ['收到'],
    }));
    await check(agent, { ...c, turns: inputs });
  }
  console.log('PASS literal commands, escaped prefixes and unanswered final user turn');
});
