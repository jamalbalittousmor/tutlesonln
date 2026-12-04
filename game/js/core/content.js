// v9: data-driven content / tuning loader.
// Sources live in content/tuning/*.json; tools/build_content.py copies them to game/assets/tuning/.
// loadTuning(name, defaults) → defaults deep-merged with the JSON file. A missing / broken file keeps the defaults
// (one console warning) — the game never fails to start because of tuning.
const cache = new Map();
const isObj = (v) => v && typeof v === 'object' && !Array.isArray(v);
export function merge(base, over) {
  const out = Array.isArray(base) ? base.slice() : { ...base };
  if (!isObj(over)) return out;
  for (const k of Object.keys(over)) {
    if (k.startsWith('_')) continue; // _doc and other comments
    out[k] = isObj(base && base[k]) && isObj(over[k]) ? merge(base[k], over[k]) : over[k];
  }
  return out;
}
export async function loadTuning(name, defaults = {}) {
  if (cache.has(name)) return cache.get(name);
  let data = null;
  try {
    const r = await fetch('assets/tuning/' + name + '.json', { cache: 'no-cache' });
    if (r.ok) data = await r.json(); else if (r.status !== 404) console.warn('[tuning]', name, r.status);
  } catch (e) { console.warn('[tuning] ' + name + ': ' + e.message + ' — defaults are used'); }
  const v = merge(defaults, data);
  cache.set(name, v);
  return v;
}
export const tuning = (name) => cache.get(name) || null;
