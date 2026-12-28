// 管理端的渐进增强：筛选下拉选中即提交，自定义日期的浮层点外面或按 Esc 收起。没有脚本时用按钮提交，功能不变。
(() => {
  document.querySelectorAll('form[data-auto-submit]').forEach((form) => {
    form.addEventListener('change', (event) => {
      if (event.target.matches('select, input[type="checkbox"]')) form.requestSubmit();
    });
  });

  document.querySelectorAll('.range-custom').forEach((box) => {
    document.addEventListener('pointerdown', (event) => {
      if (box.open && !box.contains(event.target)) box.open = false;
    });
    box.addEventListener('keydown', (event) => {
      if (event.key !== 'Escape' || !box.open) return;
      box.open = false;
      box.querySelector('summary').focus();
    });
  });
})();
