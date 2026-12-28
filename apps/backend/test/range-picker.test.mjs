/** 管理端时间范围日历（ui/account/assets/admin.js）：在轻量 DOM 里运行实际脚本，核对选择、限制、键盘与提交。 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { test } from 'node:test';

let focused = null;
class Element {
  constructor(tag = 'div') {
    this.tag = tag; this.attributes = new Map(); this.listeners = new Map(); this.children = [];
    this.dataset = {}; this.className = ''; this.text = ''; this.disabled = false; this.value = '';
  }
  setAttribute(name, value) { this.attributes.set(name, String(value)); }
  getAttribute(name) { return this.attributes.get(name) ?? null; }
  set textContent(value) { this.text = String(value); this.children = []; }
  get textContent() { return this.text + this.children.map((child) => child.textContent).join(''); }
  append(...nodes) { for (const node of nodes) { node.parent = this; this.children.push(node); } }
  replaceChildren(...nodes) { this.children = []; this.append(...nodes); }
  contains(node) { return node === this || this.children.some((child) => child.contains(node)); }
  has(className) { return this.className.split(' ').includes(className); }
  closest(selector) { return this.has(selector.slice(1)) ? this : this.parent?.closest(selector) ?? null; }
  all() { return this.children.flatMap((child) => [child, ...child.all()]); }
  querySelector(selector) {
    const attribute = /^\[([\w-]+)(?:="(.*)")?\]$/.exec(selector);
    return this.all().find((node) => (attribute
      ? node.attributes.has(attribute[1]) && (attribute[2] === undefined || node.getAttribute(attribute[1]) === attribute[2]) : node.tag === selector)) || null;
  }
  addEventListener(type, fn) { this.listeners.set(type, [...(this.listeners.get(type) || []), fn]); }
  /** 从目标开始向上冒泡。 */
  fire(type, props = {}) {
    const event = { target: this, defaultPrevented: false, preventDefault() { this.defaultPrevented = true; }, ...props };
    for (let node = this; node; node = node.parent) for (const fn of node.listeners.get(type) || []) fn(event);
    return event;
  }
  focus() { focused = this; }
}

function setup({ from, to, today }) {
  const box = new Element('details');
  Object.assign(box, { open: false, dataset: { from, to, today } });
  const [summary, form, fields] = [new Element('summary'), new Element('form'), new Element('div')];
  fields.setAttribute('data-range-fields', '');
  const inputs = ['from', 'to'].map((name) => {
    const input = new Element('input');
    input.setAttribute('name', name);
    input.setAttribute('type', 'date');
    const label = new Element('label');
    label.append(input);
    return [input, label];
  });
  fields.append(...inputs.map(([, label]) => label));
  form.append(fields);
  box.append(summary, form);
  const document = new Element('document');
  document.append(box);
  document.querySelectorAll = (selector) => (selector === '[data-range-picker]' ? [box] : []);
  document.createElement = (tag) => new Element(tag);
  vm.runInNewContext(fs.readFileSync(new URL('../ui/account/assets/admin.js', import.meta.url), 'utf8'), { document });
  const days = () => box.all().filter((node) => node.has('cal-day'));
  return {
    box, summary, form, document, days, from: inputs[0][0], to: inputs[1][0],
    open: () => { box.open = true; box.fire('toggle'); },
    day: (value) => days().find((node) => node.dataset.day === value),
    titles: () => box.all().filter((node) => node.tag === 'strong').map((node) => node.textContent),
    status: () => box.all().find((node) => node.has('cal-status')).textContent,
    marked: (className) => days().filter((node) => node.has(className)).map((node) => node.dataset.day),
    button: (label) => box.querySelector(`[aria-label="${label}"]`),
    submit: () => { form.fire('submit'); return [inputs[0][0].value, inputs[1][0].value]; },
  };
}
const RANGE = { from: '2026-11-29', to: '2026-12-28', today: '2026-12-28' };

test('日期框换成并排两个月的日历，打开时标出当前范围，今天之后不能选', () => {
  const p = setup(RANGE);
  p.open();
  assert.deepEqual([p.from.getAttribute('type'), p.to.getAttribute('type')], ['hidden', 'hidden']);
  assert.deepEqual(p.titles(), ['2026 年 11 月', '2026 年 12 月']);
  assert.equal(p.days().length, 61);
  assert.deepEqual(p.marked('is-edge'), ['2026-11-29', '2026-12-28']);
  assert.equal(p.marked('is-between').length, 28);
  assert.equal(p.status(), '2026/11/29 – 2026/12/28 · 30 天');
  assert.deepEqual(p.days().filter((node) => node.disabled).map((node) => node.dataset.day), ['2026-12-29', '2026-12-30', '2026-12-31']);
  assert.deepEqual([p.button('下个月').disabled, p.button('下一年').disabled, p.button('上个月').disabled], [true, true, false]);
  // 11 月 1 日是周日：前面补 6 个空格
  const grid = p.box.all().find((node) => node.has('cal-grid'));
  assert.equal(grid.children.slice(7).findIndex((node) => node.has('cal-day')), 6);
});

test('点开始再点结束；悬停预览；先点晚的日期也能选；提交时填回表单', () => {
  const p = setup(RANGE);
  p.open();
  p.day('2026-12-10').fire('click');
  assert.match(p.status(), /^2026\/12\/10 · 再选结束日期/);
  assert.deepEqual(p.submit(), ['2026-12-10', '2026-12-10'], '只选一天也能应用');
  p.day('2026-12-15').fire('pointerover');
  assert.equal(p.status(), '2026/12/10 – 2026/12/15 · 6 天');
  assert.ok(p.day('2026-12-12').has('is-draft'), '还没定下来时用更浅的底色');
  p.day('2026-12-03').fire('click');
  assert.equal(p.status(), '2026/12/03 – 2026/12/10 · 8 天');
  p.day('2026-12-20').fire('pointerover');
  assert.equal(p.status(), '2026/12/03 – 2026/12/10 · 8 天', '选定后悬停不再改变');
  assert.deepEqual(p.submit(), ['2026-12-03', '2026-12-10']);
  // 没应用就关掉，再打开回到当前生效的范围
  p.document.fire('pointerdown', { target: new Element() });
  assert.equal(p.box.open, false);
  p.open();
  assert.deepEqual(p.submit(), ['2026-11-29', '2026-12-28']);
});

test('翻月翻年与键盘：方向键跨月时自动翻页，不越过今天；Esc 关闭并把焦点还给按钮', () => {
  const p = setup(RANGE);
  p.open();
  p.button('上个月').fire('click');
  assert.deepEqual(p.titles(), ['2026 年 10 月', '2026 年 11 月']);
  assert.equal(focused, p.button('上个月'), '翻月后焦点留在箭头上');
  p.button('上一年').fire('click');
  assert.deepEqual(p.titles(), ['2025 年 10 月', '2025 年 11 月']);
  p.button('下一年').fire('click');
  p.button('下个月').fire('click');
  assert.equal(p.button('下个月').disabled, true);

  p.open();
  const key = (name) => { const event = (focused?.has('cal-day') ? focused : p.day('2026-12-28')).fire('keydown', { key: name }); return event; };
  focused = p.day('2026-12-28');
  assert.equal(key('ArrowRight').defaultPrevented, true);
  assert.equal(focused.dataset.day, '2026-12-28', '不越过今天');
  key('ArrowUp');
  assert.equal(focused.dataset.day, '2026-12-21');
  key('PageUp');
  key('PageUp');
  assert.equal(focused.dataset.day, '2026-10-21');
  assert.deepEqual(p.titles(), ['2026 年 10 月', '2026 年 11 月'], '焦点移出可见月份时翻页');
  assert.equal(p.days().filter((node) => node.getAttribute('tabindex') === '0').length, 1);
  key('Home');
  assert.equal(focused.dataset.day, '2026-10-19', '回到周一');
  p.box.fire('keydown', { key: 'Escape' });
  assert.deepEqual([p.box.open, focused], [false, p.summary]);
});
