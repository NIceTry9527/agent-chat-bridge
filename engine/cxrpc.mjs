import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import readline from 'node:readline';
export async function rpc(exe, home, work, isolated = false) {
  let env = Object.fromEntries(
    Object.entries(process.env).filter(([k]) =>
      /^(?:systemroot|windir|comspec|pathext|path|systemdrive|number_of_processors|processor_architecture|programfiles|programdata|LOCALAPPDATA|USERPROFILE|HOMEPATH|HOMEDRIVE|APPDATA|TEMP|TMP|HOME)$/i.test(
        k,
      ),
    ),
  );
  Object.assign(env, {
    CODEX_HOME: home,
    HTTP_PROXY: 'http://127.0.0.1:1',
    HTTPS_PROXY: 'http://127.0.0.1:1',
    NO_PROXY: 'localhost,127.0.0.1',
    OPENAI_BASE_URL: 'http://127.0.0.1:1/v1',
  });
  if (isolated)
    Object.assign(env, {
      HOME: home,
      USERPROFILE: home,
      TMP: home,
      TEMP: home,
      APPDATA: home,
      LOCALAPPDATA: home,
    });
  const child = spawn(
    exe,
    [
      'app-server',
      '--stdio',
      '-c',
      'analytics.enabled=false',
      '-c',
      'feedback.enabled=false',
      '-c',
      'check_for_update_on_startup=false',
    ],
    { cwd: work, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] },
  );
  let i = 0,
    waits = new Map(),
    errs = 0;
  child.stderr.on('data', () => errs++);
  const send = (o) => child.stdin.write(JSON.stringify(o) + '\n');
  const input = readline.createInterface({ input: child.stdout });
  input.on('line', (l) => {
    try {
      let o = JSON.parse(l);
      if (o.method && o.id != null) {
        send({ id: o.id, error: { code: -32601, message: 'No interactive capabilities' } });
        return;
      }
      if (o.id != null) waits.get(o.id)?.(o);
    } catch {}
  });
  child.on('error', () => {
    for (let r of waits.values()) r({ error: { code: -2 } });
  });
  child.on('exit', () => {
    for (let r of waits.values()) r({ error: { code: -3 } });
  });
  child.stdin.on('error', () => {});
  const ask = (method, params = {}) =>
    new Promise((resolve, reject) => {
      const id = ++i;
      const timer = setTimeout(() => {
        waits.delete(id);
        reject(Error('timeout ' + method));
      }, 30000);
      waits.set(id, (o) => {
        clearTimeout(timer);
        waits.delete(id);
        if (o.error) {
          const e = Error('RPC ' + method + ' failed ' + o.error.code);
          if (isolated) e.detail = o.error.message?.slice(0, 200);
          reject(e);
        } else resolve(o.result);
      });
      send({ id, method, params });
    });
  const close = async () => {
    if (child.exitCode !== null) return;
    await new Promise((done) => {
      const timer = setTimeout(() => {
        child.kill();
        done();
      }, 4000);
      child.once('exit', () => {
        clearTimeout(timer);
        done();
      });
      child.stdin.end();
    });
  };
  try {
    await ask('initialize', {
      clientInfo: { name: 'agent_chat_bridge', version: '3.1.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
  } catch (e) {
    await close();
    throw e;
  }
  return { ask, close };
}
