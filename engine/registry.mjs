// Listing metadata never imports an executable adapter.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.dirname(import.meta.dirname);
const builtins = new Set(['codex', 'dsh', 'claude', 'gemini', 'pi']);
const fail = (code) => {
  throw Object.assign(new Error(code), { code });
};

export function parseRegistry(doc) {
  if (doc?.version !== 1 || !Array.isArray(doc.agents)) fail('INVALID_REGISTRY');
  const seen = new Set(),
    active = new Map();
  for (const entry of doc.agents) {
    const { id, label, auto, enabled = true, module } = entry ?? {};
    if (
      typeof id !== 'string' ||
      !/^[a-z][a-z0-9-]{1,31}$/.test(id) ||
      ['codexall', 'constructor', 'prototype'].includes(id) ||
      seen.has(id) ||
      typeof label !== 'string' ||
      !label.trim() ||
      /[\x00-\x1f\x7f]/.test(label) ||
      typeof auto !== 'boolean' ||
      typeof enabled !== 'boolean' ||
      (id === 'codex' && auto)
    ) {
      fail('INVALID_REGISTRY');
    }
    seen.add(id);
    if (builtins.has(id) ? module !== undefined : module !== id + '.mjs') fail('INVALID_ADAPTER_NAME');
    if (enabled) active.set(id, Object.freeze({ id, label: label.trim(), auto, module }));
  }
  if (!active.has('codex') || active.size < 2) fail('INVALID_REGISTRY');
  return active;
}

export const registry = parseRegistry(
  JSON.parse(fs.readFileSync(path.join(root, 'agents.json'), 'utf8').replace(/^\uFEFF/, '')),
);
const loaded = new Map();
export async function adapterFor(id) {
  if (!registry.has(id)) fail('BAD_SOURCE');
  const { module } = registry.get(id);
  if (!module) return null;
  if (loaded.has(id)) return loaded.get(id);
  const dir = path.join(root, 'adapters'),
    file = path.join(dir, module);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat?.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || fs.lstatSync(dir).isSymbolicLink()) {
    fail('ADAPTER_UNAVAILABLE');
  }
  const api = await import(pathToFileURL(file).href);
  if (api.version !== 1 || ['list', 'read', 'write'].some((k) => typeof api[k] !== 'function'))
    fail('INVALID_ADAPTER');
  loaded.set(id, api);
  return api;
}
