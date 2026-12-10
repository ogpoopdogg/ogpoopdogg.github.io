// Everything is kept on this phone only, in the app's own storage (IndexedDB).
// Nothing is sent to any database or server.
const DB = 'voicenotes';
let dbp;

function open() {
  if (!dbp) {
    dbp = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        db.createObjectStore('notes', { keyPath: 'id' });
        db.createObjectStore('audio');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbp;
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(store, mode);
    const req = fn(tx.objectStore(store));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });
}

export const allNotes = () => run('notes', 'readonly', (s) => s.getAll());
export const getNote = (id) => run('notes', 'readonly', (s) => s.get(id));
export const putNote = (note) => run('notes', 'readwrite', (s) => s.put(note));
export const getAudio = (id) => run('audio', 'readonly', (s) => s.get(id));
export const putAudio = (id, blob) => run('audio', 'readwrite', (s) => s.put(blob, id));

export async function deleteNote(id) {
  await run('notes', 'readwrite', (s) => s.delete(id));
  await run('audio', 'readwrite', (s) => s.delete(id));
}

// Ask the phone not to clear this storage when space runs low.
export async function keepStorage() {
  try { return await navigator.storage?.persist?.(); } catch { return false; }
}
