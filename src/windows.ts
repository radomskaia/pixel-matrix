// `pixel-matrix setup-windows`: runs windows/setup.ps1 in a Parallels Windows VM from the Mac through
// `prlctl exec`, with no shared folder, passing it the project's Playwright version. The VM must be
// running, with someone logged on to Windows.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

import { playwrightVersion } from './connect.ts';

// src/ and dist/ are both one level down
export const SETUP_SCRIPT = fileURLToPath(new URL('../windows/setup.ps1', import.meta.url));

// prlctl exec hangs, with no error, on a command line over about 4 KB, so the script goes over in
// base64 pieces appended to a file
const CHUNK_LENGTH = 2000;
const REMOTE_BASE64 = String.raw`C:\Windows\Temp\pixel-matrix-setup.b64`;

export interface WindowsSetupOptions {
  vm: string;
  port?: number;
  /** Windows Firewall remote addresses allowed to the run-server; the local subnet by default */
  allowFrom?: string[];
  /** DOMAIN\user the run-server runs as; the user logged on by default */
  user?: string;
}

/** A PowerShell single-quoted string */
function quote(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

/** The script's parameters, as PowerShell arguments. */
export function setupArguments(
  version: string,
  { port, allowFrom, user }: Omit<WindowsSetupOptions, 'vm'>
): string {
  const args = [`-PlaywrightVersion ${quote(version)}`];

  if (port !== undefined) {
    args.push(`-Port ${Math.floor(port)}`);
  }

  if (allowFrom?.length) {
    args.push(`-AllowFrom @(${allowFrom.map((address) => quote(address)).join(', ')})`);
  }

  if (user) {
    args.push(`-User ${quote(user)}`);
  }

  return args.join(' ');
}

export function setupWindows(options: WindowsSetupOptions): void {
  const runInVm = (command: string, stdio: 'inherit' | 'pipe') => {
    const run = spawnSync(
      'prlctl',
      [
        'exec',
        options.vm,
        'powershell',
        '-NoProfile',
        '-ExecutionPolicy',
        'Bypass',
        '-Command',
        command,
      ],
      { stdio, encoding: 'utf8' }
    );

    if (run.error) {
      throw new Error(`prlctl: ${run.error.message} (is Parallels Desktop installed?)`);
    }

    if (run.status !== 0) {
      throw new Error(
        `prlctl exec failed (exit ${run.status}): is the VM "${options.vm}" running, with Parallels Tools?`
      );
    }
  };

  const script = fs.readFileSync(SETUP_SCRIPT);
  const encoded = script.toString('base64');
  const sha256 = crypto.createHash('sha256').update(script).digest('hex').toUpperCase();

  for (let offset = 0; offset < encoded.length; offset += CHUNK_LENGTH) {
    const write = offset === 0 ? 'Set-Content' : 'Add-Content';
    runInVm(
      `${write} -NoNewline -Path '${REMOTE_BASE64}' -Value '${encoded.slice(offset, offset + CHUNK_LENGTH)}'`,
      'pipe'
    );
  }

  // It runs from memory: the decoded bytes are hashed and those same bytes run, so a local user who
  // swaps the file in the shared temp folder can't get their code run as SYSTEM
  runInVm(
    [
      `$bytes = [Convert]::FromBase64String((Get-Content -Raw '${REMOTE_BASE64}'))`,
      `Remove-Item '${REMOTE_BASE64}'`,
      "$hash = [BitConverter]::ToString([Security.Cryptography.SHA256]::Create().ComputeHash($bytes)).Replace('-', '')",
      `if ($hash -ne '${sha256}') { throw 'the setup script was changed on its way into the VM' }`,
      `& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($bytes))) ${setupArguments(playwrightVersion(), options)}`,
    ].join('; '),
    'inherit'
  );
}
