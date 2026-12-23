import fs from 'node:fs';
import { registry } from './registry.mjs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
export const root = path.dirname(fileURLToPath(import.meta.url));
export const local = (name) => path.join(root, name);
export const read = (name, otherwise) =>
  fs.existsSync(local(name))
    ? JSON.parse(fs.readFileSync(local(name), 'utf8').replace(/^\uFEFF/, ''))
    : otherwise;
export function save(name, value) {
  const tmp = local(name + '.' + randomUUID() + '.tmp');
  try {
    fs.writeFileSync(tmp, JSON.stringify(value, null, 2), { flag: 'wx', flush: true });
    fs.renameSync(tmp, local(name));
  } finally {
    if (fs.existsSync(tmp)) fs.unlinkSync(tmp);
  }
}
export const config = read('settings.json', {});
export const userHome = config.test ? (config.userHome ?? path.join(root, 'user')) : process.env.USERPROFILE;
export const labels = Object.fromEntries([...registry].map(([id, entry]) => [id, entry.label]));
export const all = Object.keys(labels).filter((id) => id !== 'codex');
export const groupName = (id) => labels[id] + ' · ' + path.basename(config.cwd);
export const checkSource = (source) => {
  if (!all.includes(source)) throw fault('BAD_SOURCE');
  return source;
};
export const paused = () => fs.existsSync(local('paused'));
export const disabled = () => fs.existsSync(local('disabled'));
export const active = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
};
export const fault = (code) => Object.assign(Error(code), { code });
export const same = (a, b) =>
  !!a &&
  !!b &&
  path
    .resolve(a)
    .replace(/^\\\\\?\\/, '')
    .toLowerCase() ===
    path
      .resolve(b)
      .replace(/^\\\\\?\\/, '')
      .toLowerCase();
export const iso = (t) => new Date(t ?? Date.now()).toISOString();
export function automatic() {
  if (!fs.existsSync(local('modes.json'))) return [];
  try {
    const modes = read('modes.json');
    return all.filter((k) => registry.get(k).auto && modes?.[k] === true);
  } catch {
    return [];
  }
}
export function pluginEnabled() {
  if (config.test) return !fs.existsSync(local('test-disabled'));
  try {
    if (!config.registerPlugin) return true;
    const plugin = path.join(config.home, 'plugins', 'cache', 'bridge-local', 'agent-chat-bridge');
    if (
      !fs
        .readdirSync(plugin)
        .some((version) => fs.existsSync(path.join(plugin, version, '.codex-plugin', 'plugin.json')))
    )
      return false;
    const lines = fs.readFileSync(path.join(config.home, 'config.toml'), 'utf8').split(/\r?\n/);
    let inside = false;
    for (const l of lines) {
      if (/^\s*\[/.test(l)) inside = /^\s*\[plugins\.["']agent-chat-bridge@bridge-local["']\]/.test(l);
      else if (inside && /^\s*enabled\s*=/.test(l)) return /^\s*enabled\s*=\s*true\b/.test(l);
    }
  } catch {}
  return false;
}
export const helper = path.join(
  process.env.SystemRoot,
  'System32',
  'WindowsPowerShell',
  'v1.0',
  'powershell.exe',
);
export function exePath() {
  if (fs.existsSync(config.exe)) return config.exe;
  if (config.test) throw fault('NO_CODEX');
  const result = spawnSync(
    helper,
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(Get-AppxPackage -Name OpenAI.Codex | Select-Object -First 1).InstallLocation',
    ],
    { windowsHide: true, timeout: 15000, encoding: 'utf8' },
  );
  const app = result.stdout?.trim();
  if (!app || !path.isAbsolute(app)) throw fault('NO_CODEX');
  const exe = path.join(app, 'app', 'resources', 'codex.exe');
  if (!fs.existsSync(exe)) throw fault('NO_CODEX');
  return exe;
}
export function status() {
  const monitor = read('watcher.json', {});
  const running =
    !monitor.stopped && active(monitor.pid) && Date.now() - Date.parse(monitor.heartbeat) < 180000;
  return {
    version: '3.1.0',
    paused: paused(),
    busy: active(read('busy.json', {}).pid),
    running,
    automatic: automatic(),
    monitor,
    lastScan: read('status.json', {}),
    lastCheck: read('verification.json', null),
  };
}
export function lock() {
  const file = local('busy.json'),
    temp = local('scan-' + randomUUID() + '.tmp');
  fs.writeFileSync(temp, JSON.stringify({ pid: process.pid }), { flag: 'wx' });
  try {
    for (let i = 0; i < 2; i++) {
      try {
        fs.linkSync(temp, file);
        return true;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      if (active(read('busy.json', {}).pid)) return false;
      try {
        fs.unlinkSync(file);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    return false;
  } finally {
    fs.unlinkSync(temp);
  }
}
export function release() {
  if (read('busy.json', {}).pid === process.pid) fs.unlinkSync(local('busy.json'));
}
export function code(e) {
  const text = e?.message ?? '';
  if (
    /^(RPC [\w/_]+ failed -?\d+|timeout [\w/_]+|in-progress|writer busy|source busy|unhandled-message|DSH data still being written)$/.test(
      text,
    )
  )
    return text;
  return /^[A-Z][A-Z_0-9]{1,55}$/.test(e?.code) ? e.code : 'READ_OR_WRITE_ERROR';
}
export const waiting = (e) =>
  [
    'in-progress',
    'writer busy',
    'source busy',
    'DSH data still being written',
    'EBUSY',
    'EAGAIN',
    'ENOENT',
  ].includes(code(e));
