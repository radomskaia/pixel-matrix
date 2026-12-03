import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { image, RED, tempDir, writeShot } from './helpers.ts';

const CLI = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

function run(args: string[], cwd = process.cwd()) {
  const result = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8' });

  return { code: result.status, stdout: result.stdout, stderr: result.stderr };
}

function trees(root: string, { changed }: { changed: boolean }) {
  writeShot(path.join(root, 'baseline'), 'anon', '1440', 'home', image(40, 30));
  writeShot(
    path.join(root, 'candidate'),
    'anon',
    '1440',
    'home',
    changed ? image(40, 30, RED) : image(40, 30)
  );
}

describe('pixel-matrix report', () => {
  it('exits with 1 on a difference, 0 when told not to fail on it', () => {
    const root = tempDir();
    trees(root, { changed: true });
    const args = [
      'report',
      '--baseline',
      'baseline',
      '--candidate',
      'candidate',
      '--crop-height',
      '0',
    ];

    const failing = run(args, root);
    expect(failing.code).toBe(1);
    expect(failing.stdout).toContain('total: pass 0, changed 1, missing 0, failed 0');
    expect(fs.existsSync(path.join(root, 'pixel-matrix-report.html'))).toBe(true);

    expect(run([...args, '--fail-on', 'none'], root).code).toBe(0);
    expect(run([...args, '--fail-on', 'missing'], root).code).toBe(0);
  });

  it('exits with 0 when everything passes', () => {
    const root = tempDir();
    trees(root, { changed: false });

    expect(
      run(
        ['report', '--baseline', 'baseline', '--candidate', 'candidate', '--out', 'r/out.html'],
        root
      )
    ).toMatchObject({ code: 0 });
    expect(fs.existsSync(path.join(root, 'r', 'out.json'))).toBe(true);
  });

  it('compares a matrix in worker threads', () => {
    const root = tempDir();

    for (const column of ['chromium', 'firefox', 'webkit']) {
      trees(path.join(root, column), { changed: column === 'webkit' });
    }

    const result = run(['report', '--root', root, '--jobs', '3', '--crop-height', '0']);

    expect(result.stderr).toBe('');
    expect(result.code).toBe(1);
    expect(result.stdout).toMatch(/webkit: pass 0, changed 1/);
    expect(fs.readdirSync(path.join(root, 'pixel-matrix-report-assets')).sort()).toEqual([
      'chromium',
      'firefox',
      'webkit',
    ]);
  });

  it('exits with 2 on a usage error, with a message and no stack', () => {
    const wrongNumber = run([
      'report',
      '--baseline',
      'a',
      '--candidate',
      'b',
      '--threshold',
      'lots',
    ]);
    expect(wrongNumber.code).toBe(2);
    expect(wrongNumber.stderr).toBe(
      'pixel-matrix: --threshold must be a number from 0 to 1, got "lots"\n'
    );

    expect(run(['report', '--nope']).code).toBe(2);
    expect(run(['report']).stderr).toMatch(/needs --baseline and --candidate, or --root/);
    expect(run(['deploy']).stderr).toMatch(/unknown command "deploy"/);
    expect(run(['report', '--fail-on', 'everything', '--root', '.']).stderr).toMatch(
      /--fail-on takes/
    );
  });

  it("checks the matrix's and setup's arguments before touching a browser", () => {
    expect(run(['matrix']).stderr).toMatch(/matrix needs --out/);
    expect(run(['matrix', '--out', 'x', '--skip-baseline', '--skip-candidate'])).toMatchObject({
      code: 2,
      stderr: expect.stringMatching(/leave nothing to capture/),
    });
    expect(run(['setup-windows']).stderr).toMatch(/needs --vm/);
  });

  it('refuses a page --only names that the config has not', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'pixel-matrix.config.mjs'),
      "export default { baseUrl: 'http://127.0.0.1:9/', pages: [{ id: 'home', path: '' }] };"
    );

    expect(run(['capture', '--out', 'shots', '--only', 'home,hmoe'], dir)).toMatchObject({
      code: 2,
      stderr: 'pixel-matrix: unknown page "hmoe": the config has home\n',
    });
    expect(run(['capture', '--out', 'shots', '--only', ','], dir).stderr).toBe(
      'pixel-matrix: --only names no page\n'
    );
  });

  it('takes pages by tag, states and sizes, and refuses one the config has not', () => {
    const dir = tempDir();
    fs.writeFileSync(
      path.join(dir, 'pixel-matrix.config.mjs'),
      "export default { baseUrl: 'http://127.0.0.1:9/', pages: [{ id: 'a', path: '', tags: ['smoke'] }, { id: 'b', path: 'b' }] };"
    );

    expect(run(['capture', '--out', 'shots', '--tag', 'nope'], dir)).toMatchObject({
      code: 2,
      stderr: 'pixel-matrix: no page is tagged "nope": the tags are smoke\n',
    });
    expect(run(['capture', '--out', 'shots', '--only', 'b', '--tag', 'smoke'], dir).stderr).toBe(
      'pixel-matrix: none of --only b is tagged smoke\n'
    );
    expect(run(['capture', '--out', 'shots', '--tag', ','], dir).stderr).toBe(
      'pixel-matrix: --tag names no tag\n'
    );
    expect(run(['capture', '--out', 'shots', '--add', '--new'], dir).stderr).toBe(
      'pixel-matrix: --add and --new: pass one of them\n'
    );
    expect(run(['capture', '--out', 'shots', '--states', ','], dir).stderr).toBe(
      'pixel-matrix: --states names no state\n'
    );
    expect(run(['capture', '--out', 'shots', '--sizes', ','], dir).stderr).toBe(
      'pixel-matrix: --sizes names no size\n'
    );
    expect(run(['capture', '--out', 'shots', '--states', 'admin'], dir).stderr).toBe(
      'pixel-matrix: unknown state "admin": the config has default\n'
    );
    expect(run(['capture', '--out', 'shots', '--sizes', '320'], dir).stderr).toBe(
      'pixel-matrix: unknown size "320": the config has 1440, 768\n'
    );
  });

  it('prints its help and version', () => {
    expect(run(['--help'])).toMatchObject({
      code: 0,
      stdout: expect.stringContaining('pixel-matrix matrix  --out <dir>'),
    });
    expect(run(['--version']).stdout.trim()).toMatch(/^\d+\.\d+\.\d+$/);
  });
});

describe('pixel-matrix --version', () => {
  it('prints the version from package.json', () => {
    const { version } = JSON.parse(fs.readFileSync('package.json', 'utf8')) as { version: string };

    expect(run(['--version'])).toMatchObject({ code: 0, stdout: `${version}\n` });
  });
});
