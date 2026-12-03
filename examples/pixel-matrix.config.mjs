// The demo site's config; a real one looks the same. `npm run demo` serves the site's two versions
// and passes their addresses as --base-url.

/** @type {import('@pixel-matrix/cli').CaptureConfig} */
export default {
  baseUrl: 'http://127.0.0.1:4173/v1/',
  viewports: [1280, 768],
  devices: ['iPhone 13'],
  states: {
    anon: {},
    // a signed-in state would start from a saved session:
    // user: { storageState: '.auth/user.json' },
    // or sign in itself, once in each new context:
    // user: { setup: async ({ page, baseUrl }) => { await page.goto(`${baseUrl}login`); … } },
  },
  pages: [
    // the time ticks: masked, it never counts as a change
    { id: 'home', path: 'index.html', ready: '.hero', mask: ['.clock'] },
    { id: 'pricing', path: 'pricing.html', ready: '.cards' },
    { id: 'docs', path: 'docs.html' },
  ],
  stabilize: { scrolls: 1, settleMs: 100 },
};
