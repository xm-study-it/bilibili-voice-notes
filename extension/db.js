// 扩展自己的 IndexedDB：存口述录音（Blob）。offscreen 页写，标注列表读。
const DB_NAME = "voice-annotate";
function openDB() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore("audio");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}
async function dbOp(mode, fn) {
  const db = await openDB();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("audio", mode);
    const req = fn(tx.objectStore("audio"));
    tx.oncomplete = () => resolve(req && req.result);
    tx.onerror = () => reject(tx.error);
  });
}
const audioDB = {
  put: (id, blob) => dbOp("readwrite", s => s.put(blob, id)),
  get: id => dbOp("readonly", s => s.get(id)),
  del: id => dbOp("readwrite", s => s.delete(id)),
};
