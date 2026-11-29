/**
 * 整份 PDF 翻译的记录（见 docs/extension/pdf-translation.md「翻译记录」）：存在扩展自己的 IndexedDB，
 * 只在这个浏览器里，不上传、不同步。PDF 翻译页（src/pdf/）读写。
 *
 *   entries { id, fingerprint, name, srcUrl, size, pageCount, done, target, provider, createdAt, updatedAt, outs }
 *           fingerprint 是 pdf.js 给的文件指纹：同一个文件再拖进来认得出，接着用存下的译文
 *           outs { 页序号: [[原文, 译文, 机器译文] | null, …] }，下标与 lib/pdf-layout.js 拼出的段落块一一对应；
 *           打开时原文对得上的块才用（换了排版算法时不会贴错位置）
 *           done 是翻好的页数，列表里显示用
 *   files   { id, blob }   PDF 文件本身：从列表打开时不用再去原网址取
 *
 * 只留最近 MAX_ENTRIES 条、文件合计不超过 MAX_BYTES，超出时删最久没动过的。无痕窗口里打开的不记。
 * 与 lang.js 一样不能使用 import / export。
 */
(() => {
  if (globalThis.AITrPdfLibrary) return;
  const DB_NAME = 'aitr-pdfs';
  const VERSION = 1;
  const MAX_ENTRIES = 30;
  const MAX_BYTES = 500 * 1024 * 1024;
  let opening = null;

  function open() {
    opening ||= new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, VERSION);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains('entries')) db.createObjectStore('entries', { keyPath: 'id' }).createIndex('fingerprint', 'fingerprint');
        if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'id' });
      };
      request.onsuccess = () => {
        const db = request.result;
        db.onversionchange = () => { db.close(); opening = null; };
        resolve(db);
      };
      request.onerror = () => { opening = null; reject(request.error); };
    });
    return opening;
  }

  function run(stores, mode, work) {
    return open().then((db) => new Promise((resolve, reject) => {
      const tx = db.transaction(stores, mode);
      let result;
      Promise.resolve(work(tx)).then((value) => { result = value; }, reject);
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('aborted'));
    }));
  }

  const wrap = (request) => new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });

  /** 最近动过的在前。列表不需要译文，去掉 outs 省内存。 */
  const list = () => run(['entries'], 'readonly', (tx) => wrap(tx.objectStore('entries').getAll()))
    .then((all) => all.sort((a, b) => b.updatedAt - a.updatedAt).map(({ outs, ...meta }) => meta));

  const get = (id) => run(['entries'], 'readonly', (tx) => wrap(tx.objectStore('entries').get(String(id))));

  const getFile = (id) => run(['files'], 'readonly', (tx) => wrap(tx.objectStore('files').get(String(id))))
    .then((row) => row?.blob || null);

  /** 同一个文件（指纹相同）最近的一条。 */
  const findByFingerprint = (fingerprint) => (fingerprint
    ? run(['entries'], 'readonly', (tx) => wrap(tx.objectStore('entries').index('fingerprint').getAll(String(fingerprint))))
      .then((rows) => rows.sort((a, b) => b.updatedAt - a.updatedAt)[0] || null)
    : Promise.resolve(null));

  /** 只留最近 MAX_ENTRIES 条、文件合计不超过 MAX_BYTES（最新一条总是留着）。 */
  async function prune({ maxEntries = MAX_ENTRIES, maxBytes = MAX_BYTES } = {}) {
    const all = await list();
    let bytes = 0;
    const drop = all.filter((entry, i) => {
      bytes += entry.size || 0;
      return i >= maxEntries || (i > 0 && bytes > maxBytes);
    });
    for (const entry of drop) await remove(entry.id);
    return drop.length;
  }

  /** 新建一条记录连同文件，然后按上限清理旧的。 */
  async function create(entry, blob) {
    await run(['entries', 'files'], 'readwrite', (tx) => Promise.all([
      wrap(tx.objectStore('entries').put(entry)),
      blob ? wrap(tx.objectStore('files').put({ id: String(entry.id), blob })) : null,
    ]));
    await prune();
  }

  /** 改一条记录的部分字段（译文、进度、目标语言）；记录已被删掉时什么也不做，返回 false。 */
  const update = (id, patch) => run(['entries'], 'readwrite', async (tx) => {
    const store = tx.objectStore('entries');
    const entry = await wrap(store.get(String(id)));
    if (!entry) return false;
    await wrap(store.put({ ...entry, ...patch, id: entry.id }));
    return true;
  });

  const remove = (id) => run(['entries', 'files'], 'readwrite', (tx) => Promise.all([
    wrap(tx.objectStore('entries').delete(String(id))),
    wrap(tx.objectStore('files').delete(String(id))),
  ]));

  /** 撤销删除：记录与文件原样放回。 */
  const restore = (entry, blob) => run(['entries', 'files'], 'readwrite', (tx) => Promise.all([
    wrap(tx.objectStore('entries').put(entry)),
    blob ? wrap(tx.objectStore('files').put({ id: String(entry.id), blob })) : null,
  ]));

  globalThis.AITrPdfLibrary = { list, get, getFile, findByFingerprint, create, update, remove, restore, prune, MAX_ENTRIES, MAX_BYTES };
})();
