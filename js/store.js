// Local storage for analyzed matches (IndexedDB). Only the derived statistics are saved,
// never the replay file. Everything stays in this browser profile.
const DB_NAME = 'deadlock-replay-lab';
const VERSION = 1;
let dbp = null;

function db() {
  dbp ||= new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, VERSION);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains('matches')) d.createObjectStore('matches', { keyPath: 'id' });
      if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings');
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(store, mode);
    const r = fn(t.objectStore(store));
    t.oncomplete = () => resolve(r && 'result' in r ? r.result : undefined);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

/** Saved matches without their big series (for the library list). */
export async function listMatches() {
  const all = await tx('matches', 'readonly', s => s.getAll());
  return all.map(({ id, played_at, source_file, added_at, summary }) => ({ id, played_at, source_file, added_at, summary }));
}
export const getMatch = id => tx('matches', 'readonly', s => s.get(id));
export const putMatch = rec => tx('matches', 'readwrite', s => s.put(rec));
export const deleteMatch = id => tx('matches', 'readwrite', s => s.delete(id));
export const getSetting = key => tx('settings', 'readonly', s => s.get(key));
export const setSetting = (key, value) => tx('settings', 'readwrite', s => s.put(value, key));

/** Remove everything this site stored in this browser. */
export async function clearAll() {
  const d = await db();
  d.close();
  dbp = null;
  await new Promise((resolve, reject) => {
    const req = indexedDB.deleteDatabase(DB_NAME);
    req.onsuccess = req.onblocked = () => resolve();
    req.onerror = () => reject(req.error);
  });
  try { localStorage.clear(); } catch { /* ignore */ }
}
