// The matrix report's tabs, inlined into its page by src/report/html/asset.ts: ARIA tabs that arrow keys, Home
// and End move between, with the open tab in the URL's hash. A hash naming a card opens its tab and
// the folded groups around it.

(() => {
  const tabList = document.querySelector('.tabs');
  const tabs = [...tabList.querySelectorAll('.tab')];
  const byId = (id) => document.querySelector(`#${CSS.escape(id)}`);
  const paneOf = (tab) => byId(tab.getAttribute('aria-controls'));

  const select = (tab) => {
    for (const other of tabs) {
      const selected = other === tab;

      other.setAttribute('aria-selected', String(selected));
      other.tabIndex = selected ? 0 : -1;
      paneOf(other).hidden = !selected;
    }
  };

  const open = (tab) => {
    select(tab);
    history.replaceState(null, '', `#${encodeURIComponent(paneOf(tab).id)}`);
  };

  const openFromHash = () => {
    const target =
      location.hash.length > 1 ? byId(decodeURIComponent(location.hash.slice(1))) : null;
    const pane = target?.closest('.column');

    if (!pane) {
      return;
    }

    select(byId(pane.getAttribute('aria-labelledby')));

    if (target === pane) {
      return;
    }

    for (
      let group = target.closest('details');
      group;
      group = group.parentElement.closest('details')
    ) {
      group.open = true;
    }

    target.scrollIntoView();
  };

  tabList.addEventListener('click', (event) => {
    const tab = event.target.closest('.tab');

    if (tab) {
      open(tab);
    }
  });

  tabList.addEventListener('keydown', (event) => {
    const index = tabs.indexOf(document.activeElement);
    const next = { ArrowRight: index + 1, ArrowLeft: index - 1, Home: 0, End: tabs.length - 1 }[
      event.key
    ];

    if (index === -1 || next === undefined) {
      return;
    }

    event.preventDefault();
    const tab = tabs[(next + tabs.length) % tabs.length];

    open(tab);
    tab.focus();
  });

  globalThis.addEventListener('hashchange', openFromHash);
  openFromHash();
})();
