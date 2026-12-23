import fs from 'node:fs';
import { registry } from './registry.mjs';
import {
  read,
  save,
  config,
  local,
  paused,
  disabled,
  all,
  automatic,
  checkSource,
  pluginEnabled,
  code,
  fault,
  waiting,
  iso,
  status,
  lock,
  release,
} from './local.mjs';
import { discover, extract, catalog } from './sources.mjs';
import { codex } from './codex.mjs';
const [mode = 'sync', which, param, ...extra] = process.argv.slice(2);
const sourceId = which === 'codexall' ? 'codex' : which;
const target = (mode === 'catalog' ? param : mode === 'select' ? extra[0] : undefined) ?? 'codex';
const report = {
  mode,
  time: iso(),
  created: 0,
  appended: 0,
  branched: 0,
  grouped: 0,
  unchanged: 0,
  skipped: 0,
  subagents: 0,
  verified: 0,
  diverged: 0,
  pending: 0,
  issues: [],
};
const issue = (e) => {
  if (waiting(e) && mode !== 'verify') report.pending++;
  else if (report.issues.length < 20) report.issues.push(code(e));
};
function autoChange() {
  checkSource(which);
  if (!registry.get(which).auto) throw fault('MANUAL_ONLY');
  if (!['on', 'off'].includes(param) || extra.length) throw fault('BAD_MODE');
  const on = param === 'on';
  const modes = read('modes.json', {});
  if (on && !config.test) {
    const s = status();
    if (!pluginEnabled() || !s.running || disabled()) throw fault('LISTENER_UNAVAILABLE');
  }
  save('modes.json', Object.fromEntries(all.map((id) => [id, id === which ? on : modes[id] === true])));
  if (on && paused()) fs.unlinkSync(local('paused'));
  return { source: which, automatic: automatic().includes(which), paused: paused(), issues: [] };
}
async function main() {
  if (mode === 'status') return status();
  if (mode === 'pause') {
    fs.writeFileSync(local('paused'), 'paused');
    return { paused: true, issues: [] };
  }
  if (mode === 'auto') return autoChange();
  if (mode === 'resume' && paused()) fs.unlinkSync(local('paused'));
  if (!['catalog', 'select', 'sync', 'verify', 'resume', 'watch', 'organize'].includes(mode))
    throw fault('BAD_COMMAND');
  if (['catalog', 'select'].includes(mode)) {
    if (sourceId !== 'codex') checkSource(sourceId);
    if (sourceId === target || (target !== 'codex' && !all.includes(target))) throw fault('BAD_TARGET');
    if (mode === 'catalog' && extra.length) throw fault('BAD_ARGUMENTS');
  }
  const keys = mode === 'select' ? new Set((param ?? '').split(',')) : null;
  if (
    keys &&
    (extra.length > 1 || !keys.size || keys.size > 200 || [...keys].some((k) => !/^[0-9a-f]{64}$/.test(k)))
  )
    throw fault('BAD_SELECTION');
  if (!['catalog', 'select'].includes(mode) && (param || extra.length)) throw fault('BAD_ARGUMENTS');
  const stateFile = 'state.json';
  if (!config.test && (!fs.existsSync(local(stateFile)) || !config.cwd || !config.home))
    throw fault('MISSING_LOCAL_STATE');
  const write = mode !== 'catalog';
  if (write && !lock()) return { busy: true, issues: ['busy'] };
  let client;
  try {
    const state = read(stateFile, { rows: {}, skip: {}, project: null });
    if (!state.rows || !state.skip) throw fault('INVALID_LOCAL_STATE');
    let previous = JSON.stringify(state);
    const flush = () => {
      const next = JSON.stringify(state);
      if (previous !== next && write) {
        save(stateFile, state);
        previous = next;
      }
    };
    if (target !== 'codex') {
      const { transfer } = await import('./transfer.mjs');
      return await transfer({
        source: sourceId,
        allProjects: which === 'codexall',
        target,
        keys,
        state,
        flush,
        report,
      });
    }
    client = codex(state, flush, report);
    if (mode === 'catalog') return { ...(await catalog(which, state, client)), target };
    const background = mode === 'watch' || mode === 'resume';
    const canWrite = (source) =>
      !background || (!paused() && !disabled() && automatic().includes(source) && pluginEnabled());
    const sources = background
      ? automatic().filter((x) => !which || which === x)
      : ['organize', 'verify'].includes(mode)
        ? []
        : [checkSource(which)];
    report.sources = sources;
    for (const source of sources) {
      if (!canWrite(source)) continue;
      let entries;
      try {
        entries = await discover(source, state, report);
      } catch (e) {
        issue(e);
        continue;
      }
      if (keys) {
        entries = entries.filter((e) => keys.has(e.key));
        if (entries.length !== keys.size) throw fault('SELECTION_CHANGED');
      }
      for (const e of entries) {
        // A snapshot sent out by this plugin only returns to Codex by explicit selection.
        if (!keys && state.transfers?.[e.key]) {
          report.skipped++;
          continue;
        }
        const old = state.rows[e.key];
        try {
          if (old?.removed || state.skip[e.key] === e.stamp) {
            report.skipped++;
            continue;
          }
          if (old?.stamp === e.stamp && !old.pending) {
            report.unchanged++;
            continue;
          }
          if (!canWrite(source)) break;
          const c = await extract(e, mode);
          if (!c) {
            state.skip[e.key] = e.stamp;
            report.skipped++;
            continue;
          }
          await client.upsert(e, c, () => canWrite(source));
        } catch (error) {
          issue(error);
          if (error.code === 'PROJECT_UNAVAILABLE' || report.issues.length >= 6) break;
        }
      }
      if (mode !== 'select') {
        state.scanTimes ??= {};
        if (
          !state.scanTimes[source] ||
          report.created ||
          report.appended ||
          report.issues.length ||
          report.mode !== 'watch'
        )
          state.scanTimes[source] = iso();
      }
      flush();
    }
    const rows = Object.values(state.rows).filter((r) => !r.removed);
    report.tracked = rows.length;
    if (mode === 'verify' || mode === 'organize' || report.created || report.appended || report.verified) {
      const listed = await client.list();
      report.inProject = rows.filter((row) => listed.has(row.id)).length;
      if (mode === 'verify' || mode === 'organize') {
        for (const row of rows) {
          const t = listed.get(row.id);
          try {
            if (mode === 'verify') await client.verify(row, t);
            else if (t) await client.assign(row, t);
            else report.skipped++;
          } catch (e) {
            issue(e);
            if (report.issues.length >= 6) break;
          }
        }
        const after = mode === 'organize' ? await client.list() : listed;
        report.inSection = rows.filter(
          (row) => row.assignedSection && after.get(row.id)?.section?.id === row.assignedSection,
        ).length;
      }
    }
    report.stats = {};
    report.bySource = {};
    for (const row of rows) {
      const id = row.source ?? 'dsh';
      report.bySource[id] = (report.bySource[id] ?? 0) + 1;
      for (const [k, v] of Object.entries(row.stats ?? {})) report.stats[k] = (report.stats[k] ?? 0) + v;
    }
  } catch (e) {
    if (!write) throw e;
    issue(e);
  } finally {
    try {
      if (client) await client.close();
      report.time = iso();
      if (write && target === 'codex')
        save(
          mode === 'verify' ? 'verification.json' : mode === 'organize' ? 'organization.json' : 'status.json',
          report,
        );
    } finally {
      if (write) release();
    }
  }
  return report;
}
try {
  const result = await main();
  console.log(JSON.stringify(result));
  if (result?.issues?.length && !result.busy) process.exitCode = 1;
} catch (e) {
  console.log(JSON.stringify({ issues: [code(e)] }));
  process.exitCode = 1;
}
