// 管理端的渐进增强：筛选下拉选中即提交；自定义时间范围用日历选择。没有脚本时用按钮和日期框提交，功能不变。
(() => {
  document.querySelectorAll('form[data-auto-submit]').forEach((form) => {
    form.addEventListener('change', (event) => {
      if (event.target.matches('select, input[type="checkbox"]')) form.requestSubmit();
    });
  });

  /* 时间范围日历：并排两个月，点第一下是开始，点第二下是结束，悬停预览。日期都是 YYYY-MM-DD，按 UTC 计算，不受浏览器时区影响。 */
  const DAY_MS = 86_400_000;
  const toMs = (day) => Date.parse(`${day}T00:00:00Z`);
  const toDay = (ms) => new Date(ms).toISOString().slice(0, 10);
  const addDays = (day, n) => toDay(toMs(day) + n * DAY_MS);
  const monthOf = (day) => day.slice(0, 7);
  const addMonths = (month, n) => toDay(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)) - 1 + n, 1)).slice(0, 7);
  /** 同一天号的前后几个月；目标月没有这一天时取月末。 */
  const shiftMonth = (day, n) => {
    const month = addMonths(monthOf(day), n);
    const last = addDays(`${addMonths(month, 1)}-01`, -1);
    return `${month}-${day.slice(8)}` > last ? last : `${month}-${day.slice(8)}`;
  };
  const weekday = (day) => (new Date(toMs(day)).getUTCDay() + 6) % 7;
  const text = (day) => day.replaceAll('-', '/');
  const element = (tag, className = '', content = '') => {
    const node = document.createElement(tag);
    node.className = className;
    if (content) node.textContent = content;
    return node;
  };

  document.querySelectorAll('[data-range-picker]').forEach((box) => {
    const summary = box.querySelector('summary');
    const form = box.querySelector('form');
    const fields = box.querySelector('[data-range-fields]');
    const [fromInput, toInput] = [box.querySelector('[name="from"]'), box.querySelector('[name="to"]')];
    const { today, from, to } = box.dataset;
    let start; let end; let hover; let view; let focusDay;
    let buttons = new Map();

    const calendar = element('div', 'cal');
    const months = element('div', 'cal-months');
    const foot = element('div', 'cal-foot');
    const status = element('span', 'cal-status');
    status.setAttribute('aria-live', 'polite');
    const apply = element('button', 'button primary', '应用');
    apply.setAttribute('type', 'submit');
    foot.append(status, apply);
    calendar.append(months, foot);
    // 两个日期框改为隐藏字段，由日历填值；表单仍按原来的方式提交。
    fromInput.setAttribute('type', 'hidden');
    toInput.setAttribute('type', 'hidden');
    fields.replaceChildren(fromInput, toInput, calendar);

    /** 更新选中、区间与预览的样式，不重建按钮，悬停时焦点和点击不会丢。 */
    const paint = () => {
      const other = end || (hover && hover !== start ? hover : start);
      const [low, high] = other < start ? [other, start] : [start, other];
      for (const [day, button] of buttons) {
        const edge = day === low || day === high;
        button.className = ['cal-day', day === today && 'is-today', edge && 'is-edge', day > low && day < high && 'is-between',
          low !== high && day === low && 'is-low', low !== high && day === high && 'is-high', !end && 'is-draft'].filter(Boolean).join(' ');
        button.setAttribute('aria-pressed', String(edge));
        button.setAttribute('tabindex', day === focusDay ? '0' : '-1');
      }
      const days = (toMs(high) - toMs(low)) / DAY_MS + 1;
      status.textContent = end || low !== high ? `${text(low)} – ${text(high)} · ${days} 天` : `${text(start)} · 再选结束日期，或只看这一天`;
    };

    const arrow = (label, symbol, step, hidden) => {
      const button = element('button', 'cal-arrow', symbol);
      button.setAttribute('type', 'button');
      button.setAttribute('aria-label', label);
      button.disabled = hidden;
      button.addEventListener('click', () => {
        view = addMonths(view, step);
        if (monthOf(focusDay) < view || monthOf(focusDay) > addMonths(view, 1)) focusDay = `${view}-01`;
        render();
        // 翻月会重建按钮，焦点放回同一个箭头；到头变灰时放到日期上。
        const same = months.querySelector(`[aria-label="${label}"]`);
        (same.disabled ? buttons.get(focusDay) : same).focus();
      });
      return button;
    };
    const monthGrid = (month, side) => {
      const grid = element('div', 'cal-month');
      const head = element('div', 'cal-head');
      const atEnd = addMonths(view, 1) >= monthOf(today);
      const title = element('strong', '', `${month.slice(0, 4)} 年 ${Number(month.slice(5))} 月`);
      if (side === 'left') head.append(arrow('上一年', '«', -12, false), arrow('上个月', '‹', -1, false), title);
      else head.append(title, arrow('下个月', '›', 1, atEnd), arrow('下一年', '»', 12, addMonths(view, 13) > monthOf(today)));
      const body = element('div', 'cal-grid');
      for (const name of '一二三四五六日') body.append(element('span', 'cal-week', name));
      const first = `${month}-01`;
      for (let i = weekday(first); i > 0; i -= 1) body.append(element('span'));
      for (let day = first; monthOf(day) === month; day = addDays(day, 1)) {
        const button = element('button', 'cal-day', String(Number(day.slice(8))));
        button.setAttribute('type', 'button');
        button.setAttribute('aria-label', text(day));
        button.dataset.day = day;
        button.disabled = day > today;
        buttons.set(day, button);
        body.append(button);
      }
      grid.append(head, body);
      return grid;
    };
    const render = () => {
      buttons = new Map();
      months.replaceChildren(monthGrid(view, 'left'), monthGrid(addMonths(view, 1), 'right'));
      paint();
    };
    const reset = () => {
      [start, end, hover, focusDay] = [from, to, null, to];
      view = addMonths(monthOf(to), -1);
      render();
    };
    const choose = (day) => {
      if (end) [start, end] = [day, null];
      else [start, end] = day < start ? [day, start] : [start, day];
      [hover, focusDay] = [null, day];
      paint();
    };

    const dayOf = (event) => event.target.closest?.('.cal-day')?.dataset.day;
    months.addEventListener('click', (event) => { const day = dayOf(event); if (day) choose(day); });
    months.addEventListener('pointerover', (event) => {
      const day = dayOf(event);
      if (end || !day || day > today || day === hover) return;
      hover = day;
      paint();
    });
    months.addEventListener('keydown', (event) => {
      if (!dayOf(event)) return;
      const next = {
        ArrowLeft: () => addDays(focusDay, -1), ArrowRight: () => addDays(focusDay, 1), ArrowUp: () => addDays(focusDay, -7), ArrowDown: () => addDays(focusDay, 7),
        Home: () => addDays(focusDay, -weekday(focusDay)), End: () => addDays(focusDay, 6 - weekday(focusDay)),
        PageUp: () => shiftMonth(focusDay, -1), PageDown: () => shiftMonth(focusDay, 1),
      }[event.key]?.();
      if (!next) return;
      event.preventDefault();
      focusDay = next > today ? today : next;
      if (!end) hover = focusDay;
      if (monthOf(focusDay) < view) view = monthOf(focusDay);
      else if (monthOf(focusDay) > addMonths(view, 1)) view = addMonths(monthOf(focusDay), -1);
      if (buttons.has(focusDay)) paint(); else render();
      buttons.get(focusDay).focus();
    });
    form.addEventListener('submit', () => {
      fromInput.value = start;
      toInput.value = end || start;
    });
    // 每次打开都从当前生效的范围开始，上次没应用的选择不保留。
    box.addEventListener('toggle', () => { if (box.open) reset(); });
    document.addEventListener('pointerdown', (event) => {
      if (box.open && !box.contains(event.target)) box.open = false;
    });
    box.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !box.open) return;
      box.open = false;
      summary.focus();
    });
    reset();
  });
})();
