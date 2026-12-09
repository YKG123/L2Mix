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

// Custom level packs: [{ id, name, levels: { n: Uint8Array }, kind, source }], kept apart from the
// game files. source holds file system handles (Chrome, Edge), so the pack can be read again from disk.
export async function savePacks(packs) {
  const put = rows => open().then(db => new Promise((res, rej) => {
    const tx = db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).put(rows, 'packs');
    tx.oncomplete = res; tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error);
  }));
  const rows = packs.map(p => ({ id: p.id, name: p.name, levels: p.levels, kind: p.kind, source: p.source }));
  try { await put(rows); }
  catch (e) {
    // a browser that won't keep file handles here (some do not, on a page opened from disk):
    // keep the packs anyway, without where they came from
    if (!rows.some(r => r.source)) throw e;
    console.warn('could not keep where the packs came from', e);
    await put(rows.map(r => ({ ...r, source: undefined })));
  }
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

