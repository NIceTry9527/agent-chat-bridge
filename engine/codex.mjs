import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { rpc } from './cxrpc.mjs';
import { render, digest, signature, readSignature, relativeFile } from './rollouts.mjs';
import { root, config, exePath, same, fault, groupName, helper, local } from './local.mjs';
const { home, cwd } = config;
const filename = (time, id) => {
  if (!/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(id)) throw fault('INVALID_MAPPING');
  return path.join(home, relativeFile(time, id));
};
// Codex can append local settings on open. Permit only those additional entries,
// retain them verbatim on disk and branch on any independent conversation edits.
function suffix(original, body, old) {
  if (digest(original) === old.hash && body.subarray(0, original.length).equals(original))
    return body.subarray(original.length);
  const lines = original.toString('utf8').split('\n');
  if (lines.pop() !== '') return null;
  const stripped = lines.filter((line) => {
    if (!line.includes('thread_settings_applied')) return true;
    try {
      const o = JSON.parse(line);
      return !(
        o.type === 'event_msg' &&
        o.payload?.type === 'thread_settings_applied' &&
        o.payload.thread_id === old.id
      );
    } catch {
      return true;
    }
  });
  const prefix = Buffer.from(stripped.join('\n') + '\n');
  if (!body.subarray(0, prefix.length).equals(prefix) || digest(prefix) !== (old.payloadHash ?? old.hash))
    return null;
  return body.subarray(prefix.length);
}
function append(file, id, original, delta) {
  if (!delta.length) return;
  const lockfile = path.join(home, 'thread-writer-locks', id + '.lock');
  const p = spawnSync(
    helper,
    ['-NoProfile', '-NonInteractive', '-File', local('append-owned.ps1'), file, digest(original), lockfile],
    { input: delta.toString('base64'), windowsHide: true, timeout: 15000 },
  );
  if (p.status !== 0) throw Error('writer busy');
}
function publish(file, data) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, data, { flag: 'wx', flush: true });
    fs.linkSync(temp, file);
  } finally {
    if (fs.existsSync(temp)) fs.unlinkSync(temp);
  }
}
export function codex(state, flush, report) {
  let server, sections;
  async function connect() {
    if (server) return server;
    const client = await rpc(exePath(), home, root, config.test === true);
    try {
      let cursor, project;
      do {
        const page = await client.ask('project/list', { cursor, limit: 100 });
        project = page.data.find(
          (x) => (!state.project || state.project === x.id) && x.roots?.some((r) => same(r.path, cwd)),
        );
        cursor = page.nextCursor;
      } while (!project && cursor);
      if (!project) {
        if (state.project || !config.createProject || ['verify', 'catalog', 'organize'].includes(report.mode))
          throw fault('PROJECT_UNAVAILABLE');
        project = (
          await client.ask('project/create', {
            name: path.basename(cwd),
            roots: [{ path: cwd }],
            idempotencyKey: 'bridge-' + digest(cwd.toLowerCase()).slice(0, 24),
          })
        ).project;
      }
      if (!state.project) {
        state.project = project.id;
        flush();
      }
      server = client;
      return server;
    } catch (error) {
      await client.close();
      throw error;
    }
  }
  async function list(ids) {
    const { ask } = await connect();
    const byId = new Map();
    let cursor;
    do {
      const page = await ask('thread/list', {
        projectId: state.project,
        limit: 100,
        useStateDbOnly: true,
        modelProviders: [],
        includedThreadIds: ids,
        cursor,
      });
      for (const t of page.data) if (t.projectId === state.project && same(t.cwd, cwd)) byId.set(t.id, t);
      cursor = page.nextCursor;
    } while (cursor);
    return byId;
  }
  async function get(row, full = false) {
    const { ask } = await connect();
    const t = (await ask('thread/read', { threadId: row.id, includeTurns: full })).thread;
    if (t.id !== row.id || !same(t.cwd, cwd)) throw fault('UNEXPECTED_THREAD');
    if (t.modelProvider !== config.provider) throw fault('PROVIDER_CHANGED');
    return t;
  }
  async function getSection(source) {
    const { ask } = await connect();
    if (!sections) {
      let cursor;
      const result = [];
      do {
        const page = await ask('threadSection/list', { limit: 100, cursor });
        result.push(...page.data);
        cursor = page.nextCursor;
      } while (cursor);
      sections = result;
    }
    state.groups ??= {};
    const known = state.groups[source];
    let section;
    if (known) {
      section = sections.find((x) => x.id === known.id);
      if (!section) return null;
    } else {
      const base = groupName(source);
      let name = base;
      for (let n = 2; sections.some((x) => x.name === name); n++) name = base + ' (' + n + ')';
      section = (await ask('threadSection/create', { name })).section;
      sections.push(section);
    }
    state.groups[source] = { id: section.id, name: section.name };
    flush();
    return section;
  }
  async function assign(row, known) {
    if (row.groupChecked || row.removed || row.pending) return;
    const { ask } = await connect();
    const t = known ?? (await get(row));
    if (t.projectId !== state.project || !same(t.cwd, cwd) || t.id !== row.id)
      throw fault('PROJECT_MISMATCH');
    if (!t.section && !t.isPinned) {
      const section = await getSection(row.source ?? 'dsh');
      if (section) {
        const latest = await get(row);
        if (latest.projectId !== state.project) throw fault('PROJECT_MISMATCH');
        if (!latest.section && !latest.isPinned) {
          await ask('thread/section/move', { threadId: row.id, sectionId: section.id });
          const after = await get(row);
          if (after.projectId !== state.project || after.section?.id !== section.id)
            throw fault('SECTION_MISMATCH');
          row.assignedSection = section.id;
          report.grouped++;
        }
      }
    }
    row.groupChecked = true;
    flush();
  }
  async function upsert(e, c, canWrite) {
    const { key, source, stamp } = e,
      old = state.rows[key];
    const sig = signature(c);
    if (old && !old.pending && old.signature === sig) {
      old.stamp = stamp;
      report.unchanged++;
      return;
    }
    const { ask } = await connect();
    let rec = old,
      fresh = !old,
      branch = false,
      file,
      body,
      fileHash;
    if (old) {
      if (old.removed) {
        report.skipped++;
        return;
      }
      c.created = old.created ?? c.created;
      file = filename(c.created, old.id);
      if (!old.pending) {
        if (!fs.existsSync(file)) {
          old.removed = true;
          old.stamp = stamp;
          report.skipped++;
          return;
        }
        const current = (await list([old.id])).get(old.id);
        if (!current) {
          old.removed = true;
          old.stamp = stamp;
          report.skipped++;
          return;
        }
      }
      if (fs.existsSync(file)) {
        const st = fs.lstatSync(file);
        if (!st.isFile() || st.isSymbolicLink()) throw fault('UNSAFE_DESTINATION');
        const original = fs.readFileSync(file);
        body = Buffer.from(render(c, old.id, config));
        if (!body.equals(original)) {
          const delta = old.pending ? null : suffix(original, body, old);
          if (delta !== null) {
            if (!canWrite()) throw Error('source busy');
            append(file, old.id, original, delta);
            fileHash = digest(Buffer.concat([original, delta]));
            if (delta.length) report.appended++;
          } else {
            fresh = true;
            branch = true;
          }
        }
      } else fresh = true;
    }
    if (fresh) {
      if (!canWrite()) throw Error('source busy');
      const id = old?.pending && !branch ? old.id : randomUUID();
      rec = { id, source, created: c.created, pending: true };
      file = filename(c.created, id);
      body = Buffer.from(render(c, id, config));
      if (fs.existsSync(file)) throw fault('EXISTING_THREAD');
      state.rows[key] = rec;
      flush();
      publish(file, body);
      report.created++;
      if (branch) report.branched++;
    }
    const payloadHash = digest(body);
    Object.assign(rec, {
      source,
      pending: true,
      signature: sig,
      hash: fileHash ?? payloadHash,
      payloadHash,
      stamp,
      stats: c.stats,
      created: c.created,
    });
    flush();
    const thread = await get(rec, true);
    if (readSignature(thread) !== sig) throw fault('READBACK_MISMATCH');
    if (thread.projectId !== state.project)
      await ask('thread/metadata/update', { threadId: rec.id, projectId: state.project });
    if (fresh || !thread.name) await ask('thread/name/set', { threadId: rec.id, name: c.title });
    const current = await get(rec);
    if (current.projectId !== state.project) throw fault('PROJECT_MISMATCH');
    rec.pending = false;
    report.verified++;
    flush();
    await assign(rec, current);
  }
  async function verify(row, t) {
    if (!t) throw fault('NOT_IN_PROJECT');
    const full = await get(row, true);
    if (full.projectId !== state.project) throw fault('PROJECT_MISMATCH');
    if (readSignature(full) !== row.signature) report.diverged++;
    else report.verified++;
  }
  return {
    list,
    upsert,
    assign,
    verify,
    close: async () => {
      if (server) await server.close();
    },
  };
}
