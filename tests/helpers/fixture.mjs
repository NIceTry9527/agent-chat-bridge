import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

const repo = path.resolve(import.meta.dirname, '../..');
const prefix = 'agent-chat-bridge-';

export async function until(label, condition, timeout = 30000) {
  const deadline = Date.now() + timeout;
  do {
    if (condition()) return;
    await sleep(100);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for ' + label);
}

export async function withFixture(test) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const root = fs.mkdtempSync(path.join(parent, prefix));
  const engine = path.join(root, 'engine');
  const p = (name) => path.join(engine, name);
  const watchers = [];
  try {
    const home = path.join(root, 'codex');
    const userHome = path.join(root, 'user');
    const base = path.join(root, 'sessions');
    const cwd = path.join(root, 'project');
    for (const dir of [engine, home, userHome, base, cwd]) fs.mkdirSync(dir);
    const original = path.join(repo, 'engine');
    for (const entry of fs.readdirSync(original, { withFileTypes: true })) {
      const name = entry.name;
      if (entry.isFile() && (name.endsWith('.mjs') || name === 'append-owned.ps1')) {
        fs.copyFileSync(path.join(original, name), p(name));
      }
    }
    fs.copyFileSync(path.join(repo, 'agents.json'), path.join(root, 'agents.json'));
    // cxrpc invokes <exe> app-server --stdio inside the copied engine. Node
    // resolves app-server to this local script, so no client install is needed.
    fs.copyFileSync(path.join(import.meta.dirname, 'app-server.cjs'), p('app-server'));
    const cfg = {
      home,
      userHome,
      base,
      cwd,
      test: true,
      createProject: true,
      exe: process.execPath,
      node: process.execPath,
      version: '0.0.0-test',
      provider: 'fixture',
    };
    fs.writeFileSync(p('settings.json'), JSON.stringify(cfg));
    const load = (name) => import(pathToFileURL(p(name + '.mjs')).href);
    const read = (name) =>
      fs.existsSync(p(name + '.json')) ? JSON.parse(fs.readFileSync(p(name + '.json'), 'utf8')) : {};
    const env = Object.fromEntries(
      Object.entries(process.env).filter(([k]) =>
        /^(SystemRoot|windir|ComSpec|SystemDrive|ProgramFiles|ProgramData|Processor_Architecture|Number_Of_Processors|Path|PathExt)$/i.test(
          k,
        ),
      ),
    );
    Object.assign(env, {
      HOME: userHome,
      USERPROFILE: userHome,
      CODEX_HOME: home,
      APPDATA: userHome,
      LOCALAPPDATA: userHome,
      TMP: root,
      TEMP: root,
      TMPDIR: root,
    });
    const options = { cwd: engine, windowsHide: true, env };
    function invoke(expected, args) {
      const proc = spawnSync(process.execPath, [p('sync.mjs'), ...args], {
        ...options,
        encoding: 'utf8',
        timeout: 60000,
      });
      if (proc.error) throw proc.error;
      assert.equal(proc.status, expected, [args.join(' '), proc.stdout, proc.stderr].join('\n'));
      return JSON.parse(proc.stdout);
    }
    const run = (...args) => invoke(0, args);
    const bad = (...args) => {
      const report = invoke(1, args);
      assert.ok(report.issues?.length);
      return report;
    };
    const startWatcher = () => {
      const child = spawn(process.execPath, [p('watcher.mjs')], {
        ...options,
        stdio: ['ignore', 'ignore', 'inherit'],
      });
      watchers.push(child);
      return child;
    };
    async function withRpc(callback) {
      const { rpc } = await load('cxrpc');
      const client = await rpc(cfg.exe, home, engine, true);
      try {
        return await callback(client.ask);
      } finally {
        await client.close();
      }
    }
    await test({ root, engine, p, cfg, read, load, run, bad, startWatcher, withRpc });
  } finally {
    try {
      if (watchers.length) {
        fs.writeFileSync(p('disabled'), 'stop');
        const stopped = (child) => child.exitCode !== null || child.signalCode !== null;
        try {
          await until('watcher shutdown', () => watchers.every(stopped));
        } catch (error) {
          for (const child of watchers) if (!stopped(child)) child.kill();
          await until('watcher exit', () => watchers.every(stopped));
          throw error;
        }
        for (const child of watchers) assert.equal(child.exitCode, 0);
        assert.ok(!fs.existsSync(p('watcher.pid')));
      }
    } finally {
      assert.equal(path.dirname(root), parent);
      assert.ok(path.basename(root).startsWith(prefix));
      assert.equal(fs.realpathSync.native(root), root);
      fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  }
}
