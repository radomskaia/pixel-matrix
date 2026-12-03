# pixel-matrix

[![npm](https://img.shields.io/npm/v/@pixel-matrix/cli)](https://www.npmjs.com/package/@pixel-matrix/cli)

Visual regression testing in two steps. **Capture** the same pages from two builds in every state and size
with Playwright. Then **report** on them: each pair is diffed with pixelmatch, and you review one HTML page
with the changes on top.

![The report: a changed page as baseline | candidate | diff, a failed one below it](docs/report.png)

```sh
npm i -D playwright && npx playwright install chromium   # the browser capture drives

npx @pixel-matrix/cli capture --out shots/baseline  --base-url https://prod.example.com
npx @pixel-matrix/cli capture --out shots/candidate --base-url http://localhost:3000
npx @pixel-matrix/cli report  --baseline shots/baseline --candidate shots/candidate
```

Installed in a project with `npm i -D @pixel-matrix/cli`, it is the `pixel-matrix` command:
`npx pixel-matrix capture …`, or `pixel-matrix capture …` in the project's scripts.

`npm run demo` runs the whole pipeline offline on a bundled two-version site and writes
`demo-output/report.html`. CI publishes that report on every push to `main`:
**[see the live demo report](https://radomskaia.github.io/pixel-matrix/)**.

## Why another one

It grew out of a site migration: hundreds of pages, three auth states, desktop widths and phones, in
nine browsers on Linux (Docker), Windows (a VM) and macOS. Several of its design choices come from that:

- **The first screen is what's compared.** On a full page, one block that grew by 10px shifts everything
  below it, and the whole rest of the page "differs" while looking the same. By default the diff covers each
  shot's first screen. For a device that is its screen at its own pixel density, read from the manifest. A
  height change is still reported as a `Δh` badge. `--crop-height 0` compares full pages.
- **A size change is a difference, not an error.** Both images are padded to the larger canvas, and the
  extra area counts into the ratio.
- **One bad shot never stops the run.** A failed capture leaves its error, the page's HTML and a
  screenshot of what there was. A file that won't decode is reported as FAILED. A page that answers 4xx/5xx
  fails its shot, so an error page is never compared as if it were the page.
- **The report stays small.** Images are embedded as downscaled JPEGs: shown at `--panel-width`,
  embedded at ×`--panel-scale` for hi-DPI, height-capped. CHANGED pairs get panels first, under a
  `--max-panels` budget.
- **Deterministic.** Nothing reads the clock or a random source: the same trees give byte-identical
  HTML.
- **No native dependencies.** pngjs, pixelmatch and jpeg-js are pure JS: downscaling is a box filter
  written here, not `sharp`.

## The matrix: browsers × devices

`pixel-matrix matrix` runs the capture in every browser of the config's `matrix`. Each browser takes
the baseline site and then the candidate **back to back**, so the pair shares its fonts and
anti-aliasing, and a column of the report shows real drift, including drift in that browser alone.

```js
import { startParallelsTask } from '@pixel-matrix/cli';

export default {
  baseUrl: 'https://prod.example.com/',
  viewports: [1440, 1024],
  devices: ['iPhone 15', 'Pixel 7'],
  pages: [/* … */],
  matrix: {
    candidateUrl: 'http://localhost:3000/',
    browsers: [
      { name: 'macos-webkit', type: 'webkit' }, // launched here
      { name: 'linux-firefox', type: 'firefox', host: 'docker', viewports: [375, 768, 1440] }, // narrow windows for the phones
      { name: 'windows-edge', type: 'chromium', channel: 'msedge', host: 'windows' },
    ],
    hosts: {
      windows: {
        wsEndpoint: process.env.WINDOWS_WS ?? 'ws://10.211.55.3:3000/',
        localhostAs: '10.211.55.2', // how the VM reaches this machine
        start: startParallelsTask('Windows 11'), // when its run-server is down
      },
    },
  },
};
```

```sh
npx @pixel-matrix/cli matrix --out matrix --probe   # each site once in each browser: the cheap check
npx @pixel-matrix/cli matrix --out matrix           # matrix/<browser>/{baseline,candidate}
npx @pixel-matrix/cli report --root matrix --jobs 3
```

- **Where the browsers run.** `local` launches the browser here. `docker` uses Playwright's run-server
  in its official image of the installed version: the tool starts the container, publishes it on
  127.0.0.1 only and stops it at the end. A named host is a run-server on another machine. A
  `localhost` URL is rewritten to the address the host sees this machine at (`host.docker.internal`
  in Docker).
- **A phone only in its own engine.** A device is taken only by the browser of its engine: an iPhone
  in WebKit, a Pixel in Chromium. Firefox can't emulate a phone at all, so it gets its own narrow
  `viewports` instead. `devicesInOwnEngine: false` turns this off.
- **One browser down doesn't stop the run.** A browser that can't be launched or reached is
  recorded in `matrix.json`, and the rest go on. A site that doesn't answer stops the run before it
  starts.

### Browsers on other machines

A Windows machine becomes a host once: `windows/setup.ps1` (shipped in the package) installs
Node.js, Chrome, Edge and Firefox, and registers the run-server as an on-demand scheduled task in the
logged-on user's session (Edge doesn't run as SYSTEM). The firewall lets only the local subnet
through, or `-AllowFrom`. The run-server has no authentication, and whoever reaches it can run
programs on that machine. For a Parallels VM, run this from the Mac:

```sh
npx @pixel-matrix/cli setup-windows --vm "Windows 11" --allow-from 10.211.55.2
```

It pushes the script into the VM with `prlctl exec`, with no shared folder. The VM checks the
script's SHA-256 and runs the very bytes it checked.

### Part of the run

Every page, state and size by default. Each of these narrows the others, with `capture` and
`matrix`:

```sh
npx @pixel-matrix/cli capture --out shots --tag smoke              # the pages tagged smoke (`tags` in the config)
npx @pixel-matrix/cli capture --out shots --only home,account      # these pages
npx @pixel-matrix/cli matrix  --out matrix --states user --sizes iphone-15,1440
```

A size is named as its folder: `1440`, `1024x600`, `iphone-15`. In a matrix each browser takes the
sizes it has, and one with none of them sits the run out. A page, tag, state or size the config
doesn't have is a usage error.

A part of the run updates its part of `--out`: the shots it doesn't take stay, with their records,
so the tree is the last shot of each (`--add`, the default). `--new` starts `--out` anew with this
run's shots alone; in a matrix, the sites it takes in every browser, so a browser left out leaves
no column behind. A selection that leaves nothing to take is a usage error too.

### Only the pages a branch changes

`--changed` (with `capture` and `matrix`) takes only the pages that the changes since the
merge-base with `--base` (`origin/HEAD`) reach. Committed, uncommitted and untracked files count.
The files are followed up through whatever uses them: their import path, by text search. Then they
are matched against each page's `sources`:

```js
pages: [
  { id: 'home', path: '', sources: ['src/pages/index.vue'] },
  { id: 'account', path: 'account', sources: ['src/pages/account/**'] },
],
changed: {
  global: ['src/layouts/', 'src/styles/', 'vite.config.ts'],      // reaching these: every page
  include: ['src/**', 'vite.config.ts'],                          // tests, docs never change a page
  references: file => /^src\/components\/(.+)\.vue$/.test(file)   // components used by their tags
    ? [`<${path.basename(file, '.vue')}[[:space:]/>]`] : [],
},
```

A page without `sources` is always taken. The search errs towards taking a page more.

### The report: columns in parallel

Each column comes from `matrix`, or put capture pairs (a browser, a device farm, a VM) under one root
yourself:

```
matrix/
  chromium/{baseline,candidate}/…
  firefox/{baseline,candidate}/…
  webkit/{baseline,candidate}/…
```

Each column is compared in its own **worker thread**. Decoding full-page PNGs is CPU-bound and peaks at
about 2 GB per column, so the default `--jobs` comes from both the cores and the memory of the machine.
Columns start heaviest first (by bytes on disk), so no big column is left running alone at the end. The
result is one page with a tab per column, its images as files next to it, plus `report.json` for scripts.

**Verdict cache.** Each pair's result is kept by the files' path, size and mtime together with the diff
settings. `--lite` leaves PASS out of the page and doesn't even decode a pair cached as PASS, so re-running
after recapturing a few pages takes seconds.

## Config

`pixel-matrix.config.{js,mjs,ts}` in the working folder, or `--config <file>`:

```js
/** @type {import('@pixel-matrix/cli').CaptureConfig} */
export default {
  baseUrl: 'https://example.com/',
  viewports: [1440, 768, { width: 1024, height: 600 }],
  devices: ['iPhone 15', 'Pixel 7'], // Playwright's device names
  browser: 'chromium', // or 'firefox', 'webkit'
  states: {
    anon: {},
    user: { storageState: '.auth/user.json' }, // or setup: async ({ page, baseUrl }) => { … }
  },
  pages: [
    { id: 'home', path: '', ready: 'main', mask: ['.clock', '.ad'], tags: ['smoke'] },
    {
      id: 'account',
      path: 'account',
      states: ['user'],
      prepare: async ({ page }) => page.click('#tab-billing'),
    },
    { id: 'not-found', path: 'no-such-page', allowErrorStatus: true },
  ],
  stabilize: { scrolls: 3, hide: ['.chat-widget'] },
};
```

Before every shot the capture:

- stops animations and transitions, and hides the caret;
- scrolls a few screens down and back, so lazy content loads;
- waits for the fonts;
- hides `hide` selectors without moving the layout (`visibility: hidden`);
- paints `mask` selectors over.

Shots go to `<out>/<state>/<size>/<id>.png`, described in `<out>/manifest.json`.

## Report options

| Option                            | Default                  |                                                                  |
| --------------------------------- | ------------------------ | ---------------------------------------------------------------- |
| `--threshold`                     | `0.1`                    | pixelmatch's per-pixel colour distance, 0…1                      |
| `--max-diff-ratio`                | `0.02`                   | share of differing pixels a pair still passes with               |
| `--crop-height`                   | `screen`                 | `screen`, a number of px, or `0` for full pages                  |
| `--max-panels`                    | `200`                    | pairs given a baseline \| candidate \| diff panel, CHANGED first |
| `--panel-width` / `--panel-scale` | `830` / `2`              | shown width, and embedded resolution × that                      |
| `--panel-quality`                 | `78`                     | JPEG quality: the main file-size dial                            |
| `--lite`                          |                          | PASS counted, not shown                                          |
| `--display-origin`                |                          | show the candidate's URLs on this origin, not `localhost:3000`   |
| `--fail-on`                       | `changed,missing,failed` | what exits with 1; `none` to always exit 0                       |

Exit codes: `0` clean, `1` differences (by `--fail-on`), failed shots or a browser the matrix couldn't
get, `2` a usage error.

## From code

```ts
import { writeReport, DEFAULT_REPORT_OPTIONS } from '@pixel-matrix/cli';

const { summary } = writeReport('shots/baseline', 'shots/candidate', 'report.html', {
  ...DEFAULT_REPORT_OPTIONS,
  maxDiffRatio: 0.005,
});
```

## Development

```sh
npm install
npx playwright install chromium
npm test          # unit tests, the CLI from dist/, real captures in Chromium against a local server
npm run typecheck
npm run lint      # ESLint: typescript-eslint, unicorn, import order; lint:fix to fix
npm run format    # Prettier; format:check in CI
```

A pre-commit hook (husky, lint-staged) lints and formats the staged files, then runs the lint and
the typecheck; commit messages follow Conventional Commits (commitlint).

The sources run as TypeScript directly: they use only erasable syntax and `.ts` import paths, which
`tsc` rewrites to `.js` in `dist/`.

A release is a version tag: `npm version patch` (or `minor`) commits the version and tags it, and
`git push --follow-tags` sends the tag. The Release workflow then checks, builds and publishes it
to npm with provenance, signed by GitHub Actions.

## License

MIT
