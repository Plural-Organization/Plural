// The keys this browser keeps, in IndexedDB, where a private key made non-exportable stays unreadable to the page.
// The database, store and key names are the first web client's, so a browser that used it keeps its identity and
// device key.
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

/** This browser's ed25519 key under `name`, made once. The private half cannot be exported. */
export async function signingKey(name: string, tooOld: string): Promise<CryptoKeyPair> {
  const saved = await keyStore<CryptoKeyPair | undefined>("readonly", (store) => store.get(name) as IDBRequest<CryptoKeyPair | undefined>);
  if (saved) return saved;
  let made: CryptoKeyPair;
  try {
    made = (await crypto.subtle.generateKey({ name: "Ed25519" }, false, ["sign", "verify"])) as CryptoKeyPair;
  } catch {
    throw new Error(tooOld);
  }
  await keyStore("readwrite", (store) => store.put(made, name));
  return made;
}
