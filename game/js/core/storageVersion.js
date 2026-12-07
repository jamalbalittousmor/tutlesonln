// Bump only when the saved data contract changes. Do not clear other apps on this origin.
export const DATA_VERSION = 't058';
export function resetOldGameData(local, session) {
  try {
    // localStorage version is shared by every tab, sessionStorage is per tab.
    // A second open tab must still clear its own old resume/connection data.
    let changed = false;
    for (const store of [local, session]) {
      if (!store || store.getItem('tanki2011.dataVersion') === DATA_VERSION) continue;
      for (const key of Object.keys(store)) if (key.startsWith('tanki2011.')) store.removeItem(key);
      store.setItem('tanki2011.dataVersion', DATA_VERSION); changed = true;
    }
    return changed;
  } catch { return false; }
}
try { resetOldGameData(globalThis.localStorage, globalThis.sessionStorage); } catch { /* storage disabled */ }
