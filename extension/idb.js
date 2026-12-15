// Shared by the recorder panel and Studio: hands extracted rigs from one extension page to the other through IndexedDB.
const SS = {
  open() { return new Promise((res, rej) => { const r = indexedDB.open('spine-studio', 1); r.onupgradeneeded = () => r.result.createObjectStore('kv'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); },
  async put(k, v) { const db = await this.open(); return new Promise((res, rej) => { const t = db.transaction('kv', 'readwrite'); t.objectStore('kv').put(v, k); t.oncomplete = () => { db.close(); res(); }; t.onerror = () => rej(t.error); }); },
  async get(k) { const db = await this.open(); return new Promise((res, rej) => { const q = db.transaction('kv').objectStore('kv').get(k); q.onsuccess = () => { db.close(); res(q.result); }; q.onerror = () => rej(q.error); }); },
  // the plain, structured-cloneable shape of a rig that Studio works with (needs a skeleton and an atlas)
  toRig: g => ({ name: g.name, ext: g.ext, main: g.main, atlas: g.atlas, spine: g.spine, anims: g.anims || [],
    pages: g.pages.map(p => ({ name: p.name, size: p.size || null, blob: p.blob || null })) }),
  channel: () => new BroadcastChannel('spine-studio'),
};
