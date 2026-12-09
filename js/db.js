// On-device database (IndexedDB). Stores: kv (settings), sessions, songs.
const DB_NAME = 'sur-riyaz', VER = 1;
let dbp = null;
function open() {
  if (dbp) return dbp;
  dbp = new Promise((res, rej) => {
    const r = indexedDB.open(DB_NAME, VER);
    r.onupgradeneeded = () => {
      const d = r.result;
      if (!d.objectStoreNames.contains('kv')) d.createObjectStore('kv');
      if (!d.objectStoreNames.contains('sessions')) d.createObjectStore('sessions', { keyPath: 'id' }).createIndex('at', 'at');
      if (!d.objectStoreNames.contains('songs')) d.createObjectStore('songs', { keyPath: 'id' });
    };
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
  // ask the browser not to evict our data
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  return dbp;
}
async function tx(store, mode, fn) {
  const d = await open();
  return new Promise((res, rej) => {
    const t = d.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then((v) => { out = v; });
    t.oncomplete = () => res(out);
    t.onerror = () => rej(t.error);
  });
}
const req = (r) => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

export const db = {
  async get(key, fallback = null) {
    const v = await tx('kv', 'readonly', (s) => req(s.get(key)));
    return v === undefined ? fallback : v;
  },
  set: (key, val) => tx('kv', 'readwrite', (s) => { s.put(val, key); }),
  addSession: (sess) => tx('sessions', 'readwrite', (s) => { s.put(sess); }),
  delSession: (id) => tx('sessions', 'readwrite', (s) => { s.delete(id); }),
  sessions: () => tx('sessions', 'readonly', (s) => req(s.getAll())).then((a) => a.sort((x, y) => x.at - y.at)),
  saveSong: (song) => tx('songs', 'readwrite', (s) => { s.put(song); }),
  delSong: (id) => tx('songs', 'readwrite', (s) => { s.delete(id); }),
  songs: () => tx('songs', 'readonly', (s) => req(s.getAll())).then((a) => a.sort((x, y) => y.updated - x.updated)),
  async exportAll() {
    const kvKeys = await tx('kv', 'readonly', (s) => req(s.getAllKeys()));
    const kv = {};
    for (const k of kvKeys) kv[k] = await this.get(k);
    return { app: 'sur-riyaz', version: 1, exported: new Date().toString(), kv, sessions: await this.sessions(), songs: await this.songs() };
  },
  async importAll(data) {
    if (!data || data.app !== 'sur-riyaz') throw new Error('This file is not a Sur backup.');
    for (const [k, v] of Object.entries(data.kv || {})) await this.set(k, v);
    for (const s of data.sessions || []) await this.addSession(s);
    for (const s of data.songs || []) await this.saveSong(s);
  },
};
