'use strict';
// The existing editor is rendered server-side. Carry only the list view across
// its GET and POST/redirect, separately for each tab and each settings page.
(() => {
  const list = document.querySelector('.settings-list');
  const modal = document.querySelector('dialog#edit');
  if (!list || !modal) return;
  const grid = list.querySelector('.settings-table-scroll');
  const search = list.querySelector('[data-row-search]');
  const help = document.querySelector('details.settings-help');
  const nav = document.getElementById('nav');
  const storageKey = 'purchase.settings.view:' + location.pathname;
  const current = new URLSearchParams(location.search);
  const editId = current.get('repair') || current.get('edit');
  const rowId = editId ? (current.has('repair') ? 'rule-' : 'material-') + editId : '';

  function remember(destination, id) {
    const row = id && document.getElementById(id);
    const state = {
      destination, time: Date.now(), query: search.value, help: !!help?.open,
      x: window.scrollX, y: window.scrollY, nav: nav?.scrollTop,
      left: grid.scrollLeft, top: grid.scrollTop, id,
      offset: row && !row.hidden ? row.getBoundingClientRect().top - grid.getBoundingClientRect().top : null
    };
    try { sessionStorage.setItem(storageKey, JSON.stringify(state)); }
    catch { /* Editing must still work when browser storage is disabled. */ }
  }
  function take() {
    try {
      const raw = sessionStorage.getItem(storageKey);
      sessionStorage.removeItem(storageKey);
      const state = JSON.parse(raw);
      if (state && state.destination === location.search && !location.hash &&
          Date.now() - state.time < 120000) return state;
    } catch { /* Ignore unavailable or malformed state. */ }
  }

  list.addEventListener('click', event => {
    const link = event.target.closest('a[data-edit]');
    if (!link || event.defaultPrevented || event.button !== 0 || event.ctrlKey ||
        event.metaKey || event.altKey || event.shiftKey) return;
    remember(link.search, link.closest('tr').id);
  });
  modal.querySelector('form.entry').addEventListener('submit', event => {
    if (!event.defaultPrevented) remember('', rowId);
  });
  const create = document.querySelector('a[data-new-setting]');
  create?.addEventListener('click', event => {
    if (!event.defaultPrevented && !event.ctrlKey && !event.metaKey && !event.shiftKey && !event.altKey)
      remember(create.search, '');
  });

  const state = take();
  if (!state) return;
  if (help) help.open = state.help;
  // search.js has already registered the filter. Restore it before measuring rows.
  search.value = state.query;
  search.dispatchEvent(new Event('input', {bubbles:true}));
  const row = state.id && document.getElementById(state.id);
  function restore() {
    grid.scrollLeft = state.left;
    grid.scrollTop = state.top;
    // Keep the edited item in view even if an updated name changed its sort order.
    if (row && !row.hidden && state.offset !== null) {
      grid.scrollTop += row.getBoundingClientRect().top - grid.getBoundingClientRect().top - state.offset;
    }
    if (nav) nav.scrollTop = state.nav || 0;
    window.scrollTo(state.x, state.y);
  }
  restore();
  window.addEventListener('pageshow', e => { if (!e.persisted) restore(); }, {once:true});
  if (modal.hasAttribute('data-auto')) {
    modal.addEventListener('close', () => {
      if (row && !row.hidden) row.querySelector('[data-edit]')?.focus({preventScroll:true});
      restore();
    }, {once:true});
  }
})();
