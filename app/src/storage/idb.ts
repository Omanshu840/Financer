// Tiny IndexedDB key-value store. Namespaced per environment/project/user.
// NOTE: IndexedDB is not encrypted secure storage.
const DB = 'finance-tracker';
const STORE = 'kv';

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(STORE, mode);
    const r = fn(t.objectStore(STORE));
    t.oncomplete = () => resolve(r ? (r as IDBRequest<T>).result : undefined);
    t.onerror = () => reject(t.error);
  });
}

export const kv = {
  get: <T>(key: string) => tx<T>('readonly', (s) => s.get(key) as IDBRequest<T>),
  set: (key: string, value: unknown) => tx('readwrite', (s) => { s.put(value, key); }),
  del: (key: string) => tx('readwrite', (s) => { s.delete(key); }),
  /** Delete every key under a namespace prefix. */
  async purge(prefix: string) {
    const db = await open();
    await new Promise<void>((resolve, reject) => {
      const t = db.transaction(STORE, 'readwrite');
      const s = t.objectStore(STORE);
      const range = IDBKeyRange.bound(prefix, prefix + '￿');
      s.delete(range);
      t.oncomplete = () => resolve();
      t.onerror = () => reject(t.error);
    });
  },
};
