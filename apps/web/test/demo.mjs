// 演示视频的播放顺序：片头标题与说明是页面上的文字（视频里没有），由 main.js 按 data-cues 控制。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const script = fs.readFileSync(new URL('../public/main.js', import.meta.url), 'utf8');
const start = script.indexOf("  const frames = document.querySelectorAll('.frame[data-video]');");
const end = script.indexOf('  /* ---------------------------------------------------------- 全屏分页 */', start);
assert.ok(start > 0 && end > start);

const classes = (...names) => {
  const set = new Set(names);
  return { add: (...n) => n.forEach((x) => set.add(x)), remove: (...n) => n.forEach((x) => set.delete(x)), contains: (n) => set.has(n), toggle: (n, on) => (on ? set.add(n) : set.delete(n)) };
};

function setup({ reduceMotion = false } = {}) {
  const lines = ['一', '二', '三'].map((text) => ({ text, classList: classes() }));
  const video = {
    currentTime: 0, paused: true, handlers: {}, classList: classes(),
    addEventListener(type, fn) { (this.handlers[type] ||= []).push(fn); },
    fire(type) { (this.handlers[type] || []).forEach((fn) => fn()); },
    play() { this.paused = false; this.fire('playing'); return Promise.resolve(); },
    pause() { if (!this.paused) { this.paused = true; this.fire('pause'); } },
    setAttribute() {}, remove() { this.removed = true; },
  };
  const body = { appended: [], appendChild(node) { this.appended.push(node); }, querySelectorAll: () => [] };
  const frame = {
    dataset: { video: '/assets/demo-x-zh.mp4', cues: '0 2.5 5' }, classList: classes('frame'), offsetWidth: 1,
    querySelector: () => body, querySelectorAll: () => lines,
  };
  const observers = [];
  const timers = new Map();
  let ids = 0;
  let paint = null;
  const doc = { hidden: false, handlers: {}, querySelectorAll: () => [frame], createElement: () => video, addEventListener(type, fn) { this.handlers[type] = fn; } };
  vm.runInNewContext(script.slice(start, end), {
    document: doc, navigator: {}, reduceMotion, hasIO: true,
    IntersectionObserver: class { constructor(fn) { this.fn = fn; this.targets = []; observers.push(this); } observe(t) { this.targets.push(t); } unobserve() {} },
    setTimeout: (fn) => { timers.set(ids += 1, fn); return ids; }, clearTimeout: (id) => timers.delete(id),
    requestAnimationFrame: (fn) => { paint = fn; return 1; }, cancelAnimationFrame: () => { paint = null; },
  });
  const [playback, lazy] = observers;
  lazy.fn([{ isIntersecting: true, target: frame }], lazy); // 快到视口：挂上视频
  return {
    frame, video, lines, doc, playback, timers,
    see: (on) => playback.fn([{ isIntersecting: on, target: video }]),
    tick: () => { const [[id, fn]] = timers; timers.delete(id); fn(); },
    at: (t) => { video.currentTime = t; paint?.(); return lines.filter((l) => l.classList.contains('is-on')).map((l) => l.text).join(); },
  };
}

{
  const d = setup();
  d.video.fire('loadeddata');
  assert.deepEqual(d.playback.targets, [d.video], '数据到了才等它进入视口');
  d.see(true);
  assert.ok(d.frame.classList.contains('is-titling') && !d.frame.classList.contains('is-playing') && d.video.paused, '先显示标题，还不播放');
  d.tick();
  assert.ok(d.frame.classList.contains('is-playing') && !d.video.paused, '标题之后开始播放');
  assert.deepEqual([0, 2.4, 2.5, 4.9, 5, 9].map(d.at), ['一', '一', '二', '二', '三', '三'], '说明按时间点切换，一次一句');

  d.video.fire('ended');
  d.tick();
  assert.ok(!d.frame.classList.contains('is-playing') && d.video.currentTime === 0, '播完回到标题，从头再来');
  d.tick();
  assert.equal(d.at(0.1), '一');

  d.see(false);
  assert.ok(d.video.paused && d.timers.size === 0, '离开视口暂停');
  d.see(true);
  d.see(false);
  assert.equal(d.timers.size, 0, '标题还没显示完就离开时不会再播放');
  d.see(true);
  d.tick();
  d.doc.hidden = true;
  d.doc.handlers.visibilitychange();
  assert.ok(d.video.paused, '切到别的标签页暂停');
}
{
  const d = setup({ reduceMotion: true });
  d.video.fire('loadeddata');
  assert.ok(d.video.controls && d.frame.classList.contains('is-manual') && !d.playback.targets.length, '减少动效时给播放控件，不自动播放');
  d.video.play();
  assert.equal(d.at(3), '二', '手动播放时说明照样跟着走');
  d.video.fire('ended');
  assert.equal(d.timers.size, 0, '手动播放不自动重来');
}
{
  const d = setup();
  d.video.fire('error');
  assert.ok(d.video.removed && d.frame.classList.contains('is-broken'), '视频加载失败时撤下标题，露出占位层');
}
console.log('标题、播放、说明切换、重播、暂停与减少动效通过');
