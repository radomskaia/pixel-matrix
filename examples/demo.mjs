// The whole pipeline on the demo site, offline: serve its two versions, capture both, report.
//   npm run demo   → demo-output/report.html

import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { capture, DEFAULT_REPORT_OPTIONS, writeReport } from '../dist/index.js';

import config from './pixel-matrix.config.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const site = path.join(here, 'demo-site');
const out = path.resolve('demo-output');
const PORT = 4173;

const server = http.createServer((request, response) => {
  const file = path.join(
    site,
    path.normalize(decodeURIComponent(new URL(request.url, 'http://x').pathname))
  );

  if (!file.startsWith(site) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    response.writeHead(404, { 'content-type': 'text/html; charset=utf-8' });
    response.end(
      '<!doctype html><h1 style="font:24px system-ui;padding:32px">404 — not found</h1>'
    );

    return;
  }

  response.writeHead(200, {
    'content-type': file.endsWith('.css') ? 'text/css; charset=utf-8' : 'text/html; charset=utf-8',
  });
  fs.createReadStream(file).pipe(response);
});

await new Promise((resolve) => server.listen(PORT, '127.0.0.1', resolve));
fs.rmSync(out, { recursive: true, force: true });

try {
  const log = (message) => console.log(message);

  console.log('capturing v1 (baseline)');
  await capture(config, {
    outDir: path.join(out, 'baseline'),
    baseUrl: `http://127.0.0.1:${PORT}/v1/`,
    log,
  });
  console.log('capturing v2 (candidate)');
  await capture(config, {
    outDir: path.join(out, 'candidate'),
    baseUrl: `http://127.0.0.1:${PORT}/v2/`,
    log,
  });

  const result = writeReport(
    path.join(out, 'baseline'),
    path.join(out, 'candidate'),
    path.join(out, 'report.html'),
    {
      ...DEFAULT_REPORT_OPTIONS,
      title: 'Acme: v1 vs v2',
      // stricter than the default 2%: the demo's button change is small
      maxDiffRatio: 0.002,
      // three panels side by side in one screen
      panelWidth: 520,
      baselineLabel: 'v1',
      candidateLabel: 'v2',
    }
  );

  console.log(
    `\n${Object.entries(result.summary.totals)
      .map(([category, count]) => `${category} ${count}`)
      .join(', ')}`
  );
  console.log(`report: ${path.relative(process.cwd(), result.htmlFile)}`);
} finally {
  server.close();
}
