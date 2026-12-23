// Check a checkout or extracted release, including ignored files. Never print matched content.
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { registry } from '../engine/registry.mjs';

const root = path.dirname(import.meta.dirname);
const plugin = 'marketplace/plugins/agent-chat-bridge/';
const skill = plugin + 'skills/agent-chat-bridge/';
const expected = new Set([
  '.gitignore',
  '.gitattributes',
  'LICENSE',
  'README.md',
  'README.en.md',
  'SECURITY.md',
  'CONTRIBUTING.md',
  'CHANGELOG.md',
  'package.json',
  'agents.json',
  'install.ps1',
  'panel.ps1',
  'manage.ps1',
  'run-listener.ps1',
  '.github/ISSUE_TEMPLATE/bug.md',
  '.github/ISSUE_TEMPLATE/adapter.md',
  '.github/workflows/test.yml',
  'engine/append-owned.ps1',
  'docs/screenshots/panel.png',
  'docs/architecture.md',
  'docs/adding-an-agent.md',
  'docs/privacy.md',
  'docs/testing.md',
  'scripts/check-release.mjs',
  'adapters/sample-json.mjs',
  'examples/roundtrip.mjs',
  'marketplace/.agents/plugins/marketplace.json',
  plugin + '.codex-plugin/plugin.json',
  skill + 'SKILL.md',
  skill + 'agents/openai.yaml',
  skill + 'scripts/manage.ps1',
  'tests/helpers/app-server.cjs',
  'tests/helpers/fixture.mjs',
  'tests/install.ps1',
  'tests/codex-smoke.mjs',
]);
for (const name of [
  'agent-read',
  'codex',
  'codex-read',
  'cxrpc',
  'dsh-read',
  'dsh-write',
  'external-write',
  'local',
  'registry',
  'rollouts',
  'sources',
  'sync',
  'transfer',
  'watcher',
])
  expected.add('engine/' + name + '.mjs');
for (const name of ['all', 'dsh-write', 'extension', 'external-write', 'routes', 'sync', 'watch'])
  expected.add('tests/test-' + name + '.mjs');
for (const entry of registry.values()) if (entry.module) expected.add('adapters/' + entry.module);
const image = 'docs/screenshots/panel.png';
const patterns = [
  [
    'user path',
    /(?:\b[a-z]:[\\/]+(?:users|documents and settings)[\\/]+|\/(?:home|Users)\/[\w.-]+|\\\\[\w.-]+\\Users\\)/i,
  ],
  ['absolute drive path', /\b[A-Za-z]:[\\/]+(?![\\/]*(?:Projects|test)[\\/])/i],
  ['email', /\b[\w.%-]+@[a-z\d.-]+\.[a-z]{2,}\b/i],
  [
    'token',
    /\b(?:sk-[a-z\d_-]{18,}|gh[opsur]_[a-z\d_-]{24,}|github_pat_[a-z\d_-]{20,}|AIza[\w-]{32,}|AKIA[A-Z0-9]{16})\b/i,
  ],
  [
    'sensitive material',
    /-----BEGIN (?:\w+ )?PRIVATE KEY-----|https?:\/\/[^/\s@:]+:[^/\s@]+@|\bBearer\s+[\w-]{18,}/i,
  ],
  ['record identifier', /\b[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}\b/i],
];
const failures = [];
const files = new Set();
function inspect(dir, prefix = '') {
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const name = prefix + item.name;
    if (name === '.git') continue;
    const file = path.join(dir, item.name);
    if (item.isDirectory() && !item.isSymbolicLink()) {
      // Git does not store empty folders. Check every file, even inside ignored directories.
      inspect(file, name + '/');
      continue;
    }
    if (!expected.has(name) || !item.isFile() || item.isSymbolicLink()) {
      failures.push('unexpected file or link');
      continue;
    }
    files.add(name);
    const data = fs.readFileSync(file);
    if (name === image) {
      let i = 8;
      if (!data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) failures.push('invalid PNG');
      while (i + 12 <= data.length) {
        const kind = data.toString('ascii', i + 4, i + 8);
        if (!['IHDR', 'IDAT', 'IEND', 'pHYs', 'sRGB', 'gAMA', 'cHRM'].includes(kind))
          failures.push('unexpected PNG metadata');
        i += data.readUInt32BE(i) + 12;
        if (kind === 'IEND') break;
      }
      if (i !== data.length) failures.push('unexpected PNG data');
      continue;
    }
    if (data.includes(0)) failures.push(name + ' binary data');
    const text = new TextDecoder('utf-8', { fatal: true }).decode(data);
    if (name.endsWith('.json')) JSON.parse(text);
    for (const [label, pattern] of patterns) if (pattern.test(text)) failures.push(name + ' ' + label);
    if (name.endsWith('.md'))
      for (const [, link] of text.matchAll(/\]\(([^)#\s]+)\)/g)) {
        if (!link.includes('://') && !fs.existsSync(path.resolve(dir, link)))
          failures.push(name + ' broken relative link');
      }
  }
}
inspect(root);
for (const name of expected) if (!files.has(name)) failures.push('missing ' + name);
if (fs.existsSync(path.join(root, '.git')) && process.argv.includes('--committed')) {
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  const tracked = new Set(git('ls-tree', '-r', '-z', '--name-only', 'HEAD').split('\0').filter(Boolean));
  if (tracked.size !== files.size || [...files].some((name) => !tracked.has(name)))
    failures.push('tree mismatch');
  if (git('status', '--porcelain').trim()) failures.push('dirty working tree');
}
if (failures.length) {
  console.error('Release check failed', failures);
  process.exitCode = 1;
} else
  console.log('PASS release checks on ' + files.size + ' files, including image metadata and relative links');
