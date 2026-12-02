# One-time setup of a Windows machine as a pixel-matrix host: its browsers for `pixel-matrix matrix`
# (see README, "Browsers on other machines"). Safe to re-run. Run as an administrator, or from a Mac
# with Parallels through `pixel-matrix setup-windows --vm <name>` (prlctl exec runs it as SYSTEM).
#
# It installs Node.js if missing and Playwright's Chrome, Edge and Firefox into a folder every
# Windows user shares, opens the run-server's port to the local subnet only, and registers an
# on-demand scheduled task that starts the run-server, unelevated, in the session of the user
# logged on to Windows: Edge doesn't run as SYSTEM, and an interactive task needs no password.
#
# The run-server has no authentication, and whoever reaches it can launch browsers with any flags,
# i.e. run programs here: keep the port to the machine that runs the matrix (-AllowFrom).

param (
  # must match the project's playwright: npm ls playwright
  [Parameter(Mandatory = $true)]
  [string]$PlaywrightVersion,

  # DOMAIN\user the run-server runs as; the user logged on to Windows by default
  [string]$User,

  [int]$Port = 3000,

  # who may reach the run-server: Windows Firewall remote addresses, e.g. 10.211.55.2 (the Mac on
  # Parallels' shared network); the local subnet by default
  [string[]]$AllowFrom = @('LocalSubnet')
)

$ErrorActionPreference = 'Stop'

$BrowsersPath = 'C:\ms-playwright'
$ServerDir = 'C:\playwright-run-server'
$ServerScript = Join-Path $ServerDir 'run-server.cmd'
# must match SETUP_TASK_NAME in src/matrix/hosts/remote.ts, which starts this task
$TaskName = 'Playwright run-server'
$NodeDir = Join-Path $env:ProgramFiles 'nodejs'
$Npx = Join-Path $NodeDir 'npx.cmd'

if (-not $User) {
  $User = (Get-CimInstance Win32_ComputerSystem).UserName
}

if (-not $User) {
  throw 'Nobody is logged on to Windows: log in, or pass -User DOMAIN\user'
}

Write-Output "user: $User"

# Node.js 22 LTS
if (-not (Test-Path (Join-Path $NodeDir 'node.exe'))) {
  $arch = if ($env:PROCESSOR_ARCHITECTURE -eq 'ARM64') { 'arm64' } else { 'x64' }
  $distUrl = 'https://nodejs.org/dist/latest-v22.x'
  $shasums = (Invoke-WebRequest "$distUrl/SHASUMS256.txt" -UseBasicParsing).Content
  $msiMatch = [regex]::Match($shasums, "([0-9a-f]{64})\s+(node-v22\.[\d.]+-$arch\.msi)")
  $msiName = $msiMatch.Groups[2].Value
  $msiPath = Join-Path $env:TEMP $msiName

  Write-Output "installing $msiName"
  Invoke-WebRequest "$distUrl/$msiName" -OutFile $msiPath -UseBasicParsing

  if ((Get-FileHash $msiPath -Algorithm SHA256).Hash -ne $msiMatch.Groups[1].Value.ToUpper()) {
    throw "$msiName doesn't match its SHA-256 in SHASUMS256.txt"
  }
  $install = Start-Process msiexec.exe -ArgumentList "/i `"$msiPath`" /qn /norestart" -Wait -PassThru

  if ($install.ExitCode -ne 0) {
    throw "the Node.js installer exited with $($install.ExitCode)"
  }
}

Write-Output "node: $(& (Join-Path $NodeDir 'node.exe') -v)"

# Browsers, in a folder shared by every user (the run-server's user, the installing admin or SYSTEM)
New-Item -ItemType Directory -Force -Path $BrowsersPath | Out-Null
[Environment]::SetEnvironmentVariable('PLAYWRIGHT_BROWSERS_PATH', $BrowsersPath, 'Machine')
$env:PLAYWRIGHT_BROWSERS_PATH = $BrowsersPath

# One at a time: an already installed Chrome or Edge stops a combined install before the rest.
# Windows PowerShell turns a native command's stderr into errors, fatal under 'Stop'.
$ErrorActionPreference = 'Continue'

foreach ($browser in 'chrome', 'msedge', 'firefox') {
  Write-Output "installing $browser"
  & $Npx -y "playwright@$PlaywrightVersion" install $browser 2>&1 | Write-Output

  if ($LASTEXITCODE -ne 0) {
    Write-Output "$browser install exited with $LASTEXITCODE (fine if it's already installed)"
  }
}

$ErrorActionPreference = 'Stop'

# The run-server's port, to $AllowFrom only (an earlier setup's rule is narrowed too)
if (Get-NetFirewallRule -DisplayName $TaskName -ErrorAction SilentlyContinue) {
  Set-NetFirewallRule -DisplayName $TaskName -LocalPort $Port -RemoteAddress $AllowFrom
} else {
  New-NetFirewallRule -DisplayName $TaskName -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -RemoteAddress $AllowFrom | Out-Null
}

New-Item -ItemType Directory -Force -Path $ServerDir | Out-Null
Set-Content -Path $ServerScript -Encoding ASCII -Value @(
  '@echo off',
  "set PLAYWRIGHT_BROWSERS_PATH=$BrowsersPath",
  "`"$Npx`" -y playwright@$PlaywrightVersion run-server --port $Port --host 0.0.0.0"
)

# On demand only (no trigger): started by hand, or by a host's start hook (startParallelsTask)
Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue | Stop-ScheduledTask
$action = New-ScheduledTaskAction -Execute 'cmd.exe' -Argument "/c `"$ServerScript`""
$principal = New-ScheduledTaskPrincipal -UserId $User -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $TaskName -Action $action -Principal $principal -Settings $settings -Force | Out-Null

# A run-server left from an earlier setup holds the port; anything else there is not ours to stop,
# another node program (a dev server) included: only a playwright run-server's command line counts
Get-NetTCPConnection -LocalPort $Port -State Listen -ErrorAction SilentlyContinue | ForEach-Object {
  $process = Get-CimInstance Win32_Process -Filter "ProcessId = $($_.OwningProcess)" -ErrorAction SilentlyContinue

  if (-not $process) {
    return
  }

  if ($process.CommandLine -notmatch 'playwright' -or $process.CommandLine -notmatch 'run-server') {
    throw "port $Port is taken by $($process.Name) (pid $($process.ProcessId)); pass another -Port"
  }

  Stop-Process -Id $process.ProcessId -Force
}

Start-ScheduledTask -TaskName $TaskName
Write-Output "task '$TaskName' registered for $User and started"

$addresses = Get-NetIPAddress -AddressFamily IPv4 |
  Where-Object { $_.IPAddress -notlike '127.*' -and $_.IPAddress -notlike '169.254.*' } |
  ForEach-Object { "ws://$($_.IPAddress):$Port/" }
Write-Output "the host's wsEndpoint, one of: $($addresses -join ', ')"
