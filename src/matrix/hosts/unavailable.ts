// A host that couldn't be prepared (a machine that is down, Docker that won't start): its browsers
// fail to connect with the reason, so the matrix records them and goes on with the other hosts.

import type { Host } from './host.ts';

export function unavailableHost(host: Host, reason: Error): Host {
  return {
    name: host.name,
    prepare: async () => {},
    // the site's address as the host would have seen it, for the record of its browsers
    urlFor: (url) => host.urlFor(url),
    connect: async () => {
      throw reason;
    },
    release: () => {},
  };
}
