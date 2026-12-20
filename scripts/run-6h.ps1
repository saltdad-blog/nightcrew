# Windows PowerShell launcher for the qualifying six-hour shift.
# Same arguments and behaviour as scripts/run-6h.sh:
#
#   .\scripts\run-6h.ps1 night-shift-20261221 ollama:qwen2.5:3b
#
# RunId defaults to night-shift-<UTC yyyyMMdd>; Model defaults to
# $env:NIGHTCREW_MODEL, otherwise ollama:qwen2.5:3b.
# Needs SONAR_TOKEN / SONAR_PROJECT_KEY in the environment or in .env (the
# script loads .env with node --env-file). The shift writes runs\<RunId>.log
# and runs\<RunId>.jsonl while it runs.
# If it crashes, the machine reboots, or you press Ctrl+C: run this same
# command again. It resumes from the saved checkpoint without repeating
# finished steps.
# Keep the machine awake for the whole window. Do not touch the process.

param(
  [Parameter(Position = 0)]
  [string]$RunId,

  [Parameter(Position = 1)]
  [string]$Model
)

$ErrorActionPreference = 'Stop'

try {
  # Node prints UTF-8 (check marks, middle dots, rules). Keep the console and
  # the pipeline on UTF-8 so the log text is readable on any Windows locale.
  [Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)
  $OutputEncoding = [System.Text.UTF8Encoding]::new($false)
} catch {
  # No console attached (redirected output): nothing to configure.
}

$ScriptDir = if ($PSScriptRoot) { $PSScriptRoot } else { Split-Path -Parent $MyInvocation.MyCommand.Path }
$RepoRoot = Split-Path -Parent $ScriptDir
Set-Location -LiteralPath $RepoRoot

if ([string]::IsNullOrWhiteSpace($RunId)) {
  $RunId = 'night-shift-' + [DateTime]::UtcNow.ToString('yyyyMMdd')
}
if ([string]::IsNullOrWhiteSpace($Model)) {
  if ([string]::IsNullOrWhiteSpace($env:NIGHTCREW_MODEL)) {
    $Model = 'ollama:qwen2.5:3b'
  } else {
    $Model = $env:NIGHTCREW_MODEL
  }
}

$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) {
  Write-Host 'ERROR: node was not found on PATH. Install Node.js 22.18 or newer, open a new PowerShell window and run this script again.' -ForegroundColor Red
  exit 1
}

$nodeArgs = @()
if (Test-Path -LiteralPath (Join-Path $RepoRoot '.env') -PathType Leaf) {
  $nodeArgs += '--env-file=.env'
}

Write-Host "shift:  $RunId"
Write-Host "model:  $Model"
Write-Host 'window: 6 hours, one pass every 30 minutes, heartbeat every 60 seconds'
Write-Host "log:    runs/$RunId.log and runs/$RunId.jsonl"
Write-Host 'resume: run this same command again after a crash or Ctrl+C; it resumes from the saved checkpoint'
Write-Host ''

$nodeArgs += @(
  'src/bin.js', 'shift',
  '--repo', 'examples/rotting-service',
  '--id', $RunId,
  '--hours', '6',
  '--every-min', '30',
  '--heartbeat-sec', '60',
  '--max-fixes', '2',
  '--model', $Model,
  '--require-sonar'
)

& node @nodeArgs
$exitCode = $LASTEXITCODE
if ($null -eq $exitCode) { $exitCode = 0 }
if ($exitCode -ne 0) {
  Write-Host "nightcrew exited with code $exitCode. State is saved: run this same command again to resume." -ForegroundColor Yellow
}
exit $exitCode
