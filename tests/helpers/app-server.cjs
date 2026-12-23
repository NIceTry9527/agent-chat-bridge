// A stdio fixture for cxrpc. Reconstruct messages from the published rollouts
// so verification exercises disk readback across separate CLI invocations.
const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

assert.equal(process.argv[2], '--stdio');
const cfg = JSON.parse(fs.readFileSync('settings.json', 'utf8'));
const home = path.resolve(__dirname, '../codex');
assert.equal(cfg.test, true);
assert.equal(cfg.home, home);
assert.equal(process.env.CODEX_HOME, home);
const sessions = path.join(home, 'sessions');
const store = path.join(home, 'mock-state.json');
const state = fs.existsSync(store)
  ? JSON.parse(fs.readFileSync(store, 'utf8'))
  : { projects: [], sections: [], threads: {} };

function loadThread(file) {
  const rows = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const { payload: meta } = rows[0];
  assert.equal(rows[0].type, 'session_meta');
  const turns = [];
  for (const { type, payload } of rows) {
    if (type !== 'event_msg') continue;
    switch (payload.type) {
      case 'task_started':
        turns.push({ startedAt: payload.started_at, status: 'inProgress', items: [], itemsView: 'full' });
        break;
      case 'user_message':
        turns.at(-1).items.push({ type: 'userMessage', content: [{ type: 'text', text: payload.message }] });
        break;
      case 'agent_message':
        turns.at(-1).items.push({ type: 'agentMessage', text: payload.message, phase: payload.phase });
        break;
      case 'task_complete':
        Object.assign(turns.at(-1), { status: 'completed', completedAt: payload.completed_at });
        break;
    }
  }
  return {
    id: meta.id,
    path: file,
    cwd: meta.cwd,
    source: meta.source,
    threadSource: meta.thread_source,
    modelProvider: meta.model_provider,
    createdAt: Date.parse(meta.timestamp) / 1000,
    updatedAt: fs.statSync(file).mtimeMs / 1000,
    ...state.threads[meta.id],
    turns,
  };
}

function list() {
  if (!fs.existsSync(sessions)) return [];
  return fs
    .readdirSync(sessions, { recursive: true })
    .filter((file) => file.endsWith('.jsonl'))
    .map((file) => loadThread(path.join(sessions, file)));
}

function page(items, { limit, cursor }) {
  const offset = Number(cursor ?? 0);
  const end = offset + limit;
  return { data: items.slice(offset, end), nextCursor: end < items.length ? String(end) : null };
}

function handle(method, params) {
  const { threadId, projectId, sectionId, name } = params;
  const thread = () => {
    const found = list().find((t) => t.id === threadId);
    assert.ok(found, 'Unknown test thread');
    return found;
  };
  function update(values) {
    thread();
    Object.assign((state.threads[threadId] ??= {}), values);
    return {};
  }
  switch (method) {
    case 'initialize':
      return {};
    case 'project/list':
      return page(state.projects, params);
    case 'project/create': {
      const project = { id: randomUUID(), roots: params.roots, name };
      state.projects.push(project);
      return { project };
    }
    case 'threadSection/list':
      return page(state.sections, params);
    case 'threadSection/create': {
      const section = { id: randomUUID(), name };
      state.sections.push(section);
      return { section };
    }
    case 'thread/list': {
      const data = list().filter(
        (t) =>
          !t.archived &&
          (!projectId || t.projectId === projectId) &&
          (!params.includedThreadIds || params.includedThreadIds.includes(t.id)),
      );
      return page(
        data.map(({ turns, ...meta }) => meta),
        params,
      );
    }
    case 'thread/read': {
      const current = thread();
      if (!params.includeTurns) current.turns = [];
      return { thread: current };
    }
    case 'thread/turns/list':
      return page(thread().turns, params);
    case 'thread/metadata/update':
      return update({ projectId });
    case 'thread/name/set':
      return update({ name });
    case 'thread/section/move':
      return update({ section: state.sections.find((s) => s.id === sectionId) ?? null });
    case 'thread/archive':
      return update({ archived: true });
    default:
      throw Error('Unsupported mock method ' + method);
  }
}

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  if (id == null) return;
  try {
    const result = handle(method, params);
    fs.writeFileSync(store, JSON.stringify(state));
    console.log(JSON.stringify({ id, result }));
  } catch (error) {
    console.log(JSON.stringify({ id, error: { code: -32603, message: error.message } }));
  }
});
