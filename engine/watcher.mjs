// One per-user watcher. No transcript payloads, paths or titles in health reports.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  config,
  root,
  local,
  active,
  automatic,
  disabled,
  paused,
  pluginEnabled,
  iso,
  save,
  userHome,
  read,
} from './local.mjs';
import { externalRoots } from './agent-read.mjs';
const testing = config.test === true;
const delay = testing ? 450 : 12000,
  interval = testing ? 18000 : 180000;
const gate = local('watcher.pid');
function claim() {
  const tmp = gate + '.' + randomUUID() + '.tmp';
  fs.writeFileSync(tmp, String(process.pid), { flag: 'wx' });
  try {
    for (let i = 0; i < 2; i++) {
      try {
        fs.linkSync(tmp, gate);
        return true;
      } catch (e) {
        if (e.code !== 'EEXIST') throw e;
      }
      try {
        if (active(Number(fs.readFileSync(gate, 'utf8')))) return false;
        fs.unlinkSync(gate);
      } catch (e) {
        if (e.code !== 'ENOENT') throw e;
      }
    }
    return false;
  } finally {
    fs.unlinkSync(tmp);
  }
}
if (disabled() || !claim()) process.exit(0);
process.on('exit', () => {
  try {
    if (fs.readFileSync(gate, 'utf8') === String(process.pid)) fs.unlinkSync(gate);
  } catch {}
});
const prior = read('watcher.json', {});
const monitor = {
  version: '3.1.0',
  pid: process.pid,
  started: iso(),
  heartbeat: iso(),
  watching: false,
  paused: false,
  pluginEnabled: false,
  scans: 0,
  debounceSeconds: delay / 1000,
  fallbackSeconds: interval / 1000,
  automatic: [],
  listening: [],
  lastChange: prior.lastChange,
};
const watchers = new Map();
let timer,
  firstEvent,
  closing = false,
  rerun = false,
  periodic,
  control;
function heartbeat() {
  monitor.heartbeat = iso();
  try {
    save('watcher.json', monitor);
  } catch {}
}
function detach() {
  for (const w of watchers.values()) w.close();
  watchers.clear();
  monitor.watching = false;
  monitor.listening = [];
  clearTimeout(timer);
  firstEvent = 0;
}
function stop() {
  closing = true;
  detach();
  clearInterval(periodic);
  clearInterval(control);
  if (!monitor.scanning) {
    monitor.stopped = iso();
    heartbeat();
    process.exit(0);
  }
}
function allowed() {
  return !closing && !paused() && !disabled() && automatic().length > 0 && pluginEnabled();
}
function schedule(reason) {
  const now = Date.now();
  if (!firstEvent) firstEvent = now;
  clearTimeout(timer);
  timer = setTimeout(
    () => {
      firstEvent = 0;
      scan(reason);
    },
    Math.max(0, Math.min(delay, firstEvent + 60000 - now)),
  );
}
function scan(reason) {
  if (!allowed()) return;
  if (monitor.scanning) {
    rerun = true;
    return;
  }
  monitor.scanning = true;
  monitor.reason = reason;
  heartbeat();
  const child = spawn(process.execPath, [local('sync.mjs'), 'watch'], {
    cwd: root,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  let out = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (s) => {
    if (out.length < 16384) out += s;
  });
  child.on('error', () => {});
  child.once('close', (exit) => {
    monitor.scanning = false;
    monitor.lastExit = exit;
    monitor.scans++;
    monitor.lastScan = iso();
    let report;
    try {
      report = JSON.parse(out);
    } catch {}
    monitor.status = report?.busy
      ? 'busy'
      : report
        ? exit === 0
          ? 'ok'
          : 'error'
        : allowed()
          ? 'no-report'
          : 'paused';
    if (report) {
      monitor.pending = report.pending ?? 0;
      monitor.issues = report.issues?.length ?? 0;
      monitor.lastBySource ??= {};
      for (const source of report.sources ?? []) monitor.lastBySource[source] = report.time;
      if (report.created || report.appended)
        monitor.lastChange = {
          time: report.time,
          created: report.created,
          appended: report.appended,
          branched: report.branched,
        };
    }
    heartbeat();
    if (closing) return stop();
    if (rerun || monitor.status === 'busy') {
      rerun = false;
      schedule('retry');
    }
  });
}
function attach() {
  if (!allowed()) return;
  const wanted = new Map();
  for (const source of automatic()) {
    const paths = source === 'dsh' ? [config.base] : externalRoots(source, config.cwd, userHome);
    for (const dir of paths)
      try {
        if (
          !fs.lstatSync(dir).isDirectory() ||
          fs.realpathSync.native(dir).toLowerCase() !== path.resolve(dir).toLowerCase()
        )
          continue;
        wanted.set(dir, source);
        if (watchers.has(dir)) continue;
        const watcher = fs.watch(dir, { recursive: source === 'dsh' }, (event, file) => {
          if (
            !file ||
            (source === 'dsh'
              ? /^session\.v[34]\.jsonl\.zstd$/i.test(path.basename(file)) ||
                (event === 'rename' && !/[\\/]/.test(file))
              : /\.jsonl?$/i.test(file))
          )
            schedule('file');
        });
        watcher.on('error', () => {
          watcher.close();
          watchers.delete(dir);
          monitor.watching = watchers.size > 0;
          heartbeat();
        });
        watchers.set(dir, watcher);
      } catch {}
  }
  for (const [dir, w] of watchers)
    if (!wanted.has(dir)) {
      w.close();
      watchers.delete(dir);
    }
  monitor.listening = [...new Set([...watchers.keys()].map((d) => wanted.get(d)))];
  monitor.watching = watchers.size > 0;
}
function check(initial = false) {
  if (disabled()) return stop();
  const p = paused(),
    enabled = pluginEnabled(),
    on = automatic();
  const change =
    p !== monitor.paused || enabled !== monitor.pluginEnabled || on.join() !== monitor.automatic.join();
  monitor.paused = p;
  monitor.pluginEnabled = enabled;
  monitor.automatic = on;
  if (change || initial) {
    detach();
    if (allowed()) {
      attach();
      scan(initial ? 'startup' : 'resume');
    }
  }
  if (initial || change || Date.now() - Date.parse(monitor.heartbeat) >= 30000) heartbeat();
}
process.on('SIGTERM', stop);
process.on('SIGINT', stop);
control = setInterval(() => check(), testing ? 250 : 4000);
periodic = setInterval(() => {
  attach();
  scan('periodic');
}, interval);
check(true);
