const DB = "qazaq-caesura-v1";
const STORE = "credentials";
const ACCOUNT = "huggingface";

type RecordData = { key: CryptoKey; iv: Uint8Array<ArrayBuffer>; ciphertext: ArrayBuffer };

async function access<T>(
  mode: IDBTransactionMode,
  operation: (store: IDBObjectStore) => IDBRequest<T>,
  signal?: AbortSignal,
): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(DB, 1);
    open.onupgradeneeded = () => open.result.createObjectStore(STORE);
    open.onerror = () => reject(open.error);
    open.onblocked = () => {
      open.onsuccess = () => open.result.close();
      reject(new Error("Storage blocked"));
    };
    open.onsuccess = () => resolve(open.result);
  });
  try {
    signal?.throwIfAborted();
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(STORE, mode);
      const request = operation(tx.objectStore(STORE));
      // Only report a saved or deleted credential once the transaction commits.
      tx.oncomplete = () => resolve(request.result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

// Stored as one atomic record. The key is not exportable, but code running
// in this origin can still use it. Only remember credentials on trusted devices.
export async function rememberToken(token: string, signal: AbortSignal) {
  const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(token));
  await access("readwrite", store => store.put({ key, iv, ciphertext }, ACCOUNT), signal);
}

export async function loadToken() {
  const record = await access<RecordData | undefined>("readonly", store => store.get(ACCOUNT));
  if (!record) return null;
  const bytes = await crypto.subtle.decrypt({ name: "AES-GCM", iv: record.iv }, record.key, record.ciphertext);
  return new TextDecoder().decode(bytes);
}

export function forgetToken() {
  return access("readwrite", store => store.delete(ACCOUNT));
}
