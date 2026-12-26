/**
 * offscreen 文档里的文字检测入口：把 service worker 转来的图片交给 Worker，回传每一行文字的位置。
 * Worker 用到时才开，闲置一分钟关掉（模型与 wasm 占一两百 MB 内存）。出错只回错误，由页面退回原来的流程。
 */
(() => {
  const IDLE_MS = 60_000;
  let worker = null;
  let idle = 0;
  let nextId = 0;
  /** id → 回复函数 */
  const waiting = new Map();

  function close(error) {
    clearTimeout(idle);
    worker?.terminate();
    worker = null;
    for (const reply of waiting.values()) reply({ ok: false, error });
    waiting.clear();
  }

  function open() {
    if (worker) return worker;
    worker = new Worker(chrome.runtime.getURL('src/offscreen/text-detect-worker.mjs'), { type: 'module' });
    worker.onmessage = ({ data }) => {
      waiting.get(data.id)?.({ ok: data.ok === true, lines: data.lines, error: data.error });
      waiting.delete(data.id);
      rest();
    };
    worker.onerror = (event) => close(event.message || 'worker_failed');
    return worker;
  }

  function rest() {
    clearTimeout(idle);
    if (!waiting.size) idle = setTimeout(() => close('idle'), IDLE_MS);
  }

  chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
    if (message?.target !== 'offscreen' || message.type !== 'text-detect' || sender.id !== chrome.runtime.id || sender.tab) return false;
    clearTimeout(idle);
    nextId += 1;
    const id = nextId;
    waiting.set(id, sendResponse);
    try {
      open().postMessage({ id, image: message.image, frame: message.frame });
    } catch (err) {
      close(String(err?.message || err));
    }
    return true; // 异步回复
  });
})();
