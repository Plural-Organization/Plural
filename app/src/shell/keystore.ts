// The keys this browser keeps, in IndexedDB, where a private key made non-exportable stays unreadable to the page.
// The database, store and key names are the web client's own (web/src/lib/team.ts): the same browser keeps the same
// identity and device key when the page it opens becomes this build (A4).
const DATABASE = "plural";
const STORE = "keys";

function openKeys(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error("this browser keeps no keys"));
  });
}

export function keyStore<T>(mode: IDBTransactionMode, run: (store: IDBObjectStore) => IDBRequest<T>): Promise<T> {
  return openKeys().then(
    (database) =>
      new Promise<T>((resolve, reject) => {
        const request = run(database.transaction(STORE, mode).objectStore(STORE));
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error ?? new Error("this browser keeps no keys"));
      }).finally(() => database.close()),
  );
}
