// A browser launched on this machine: nothing to prepare, the sites at their own addresses.

import { importPlaywright } from '../../shared/playwright.ts';

import type { Host } from './host.ts';

export const LOCAL_HOST = 'local';

export function localHost(): Host {
  return {
    name: LOCAL_HOST,
    prepare: async () => {},
    urlFor: (url) => url,
    async connect(browser) {
      const playwright = await importPlaywright();

      return playwright[browser.type].launch(browser.channel ? { channel: browser.channel } : {});
    },
    release: () => {},
  };
}
