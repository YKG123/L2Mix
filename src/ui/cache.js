// Tiny IndexedDB wrapper that keeps the user's original game files locally.
const DB = 'l2mix', STORE = 'files';

function open() {
  return new Promise((res, rej) => {
    const r = indexedDB.open(DB, 1);
    r.onupgradeneeded = () => r.result.createObjectStore(STORE);
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });
}

export async function saveFiles(obj) {
  const db = await open();
  await new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(obj, 'data');
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}

export async function loadFiles() {
  try {
    const db = await open();
    return await new Promise((res, rej) => {
      const r = db.transaction(STORE).objectStore(STORE).get('data');
      r.onsuccess = () => res(r.result || null); r.onerror = () => rej(r.error);
    });
  } catch { return null; }
}

export async function clearFiles() {
  const db = await open();
  await new Promise(res => { const tx = db.transaction(STORE, 'readwrite'); tx.objectStore(STORE).delete('data'); tx.oncomplete = res; });
}

// Custom level packs: [{ id, name, levels: { n: Uint8Array }, kind }], kept apart from the game files.
export async function savePacks(packs) {
  const db = await open();
  await new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(packs.map(p => ({ id: p.id, name: p.name, levels: p.levels, kind: p.kind })), 'packs');
    tx.oncomplete = res; tx.onerror = () => rej(tx.error);
  });
}

export async function loadPacks() {
  try {
    const db = await open();
    return await new Promise((res, rej) => {
      const r = db.transaction(STORE).objectStore(STORE).get('packs');
      r.onsuccess = () => res(r.result || []); r.onerror = () => rej(r.error);
    });
  } catch { return []; }
}

