[CmdletBinding()]
param()

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$PidDir = Join-Path $RootDir 'local-tools\pids'

Write-Host "=== NetShare Infrastructure Shutdown ==="

$targets = @(
    @{ File = 'ml-service.pid'; Pattern = 'python'; Label = 'ML Ranking Microservice' },
    @{ File = 'mailpit.pid'; Pattern = 'mailpit'; Label = 'Mailpit SMTP/Inbox' },
    @{ File = 'memurai.pid'; Pattern = 'memurai'; Label = 'Memurai Redis Server' }
)

foreach ($target in $targets) {
    $pidPath = Join-Path $PidDir $target.File
    if (-not (Test-Path $pidPath)) {
        Write-Host "[SKIP] $($target.Label): not started by script ($($target.File) absent)"
        continue
    }

    $rawPid = (Get-Content $pidPath -ErrorAction SilentlyContinue | Select-Object -First 1)
    if ($rawPid -match '^\d+$') {
        $procId = [int]$rawPid
        $proc = Get-Process -Id $procId -ErrorAction SilentlyContinue
        if ($proc -and $proc.ProcessName -match $target.Pattern) {
            Stop-Process -Id $procId -Force -ErrorAction SilentlyContinue
            Write-Host "[STOP] Stopped $($target.Label) (PID=$procId)" -ForegroundColor Yellow
        } else {
            Write-Host "[SKIP] PID $procId no longer matches $($target.Label)"
        }
    }
    Remove-Item $pidPath -Force -ErrorAction SilentlyContinue
}

Write-Host "Infrastructure stop complete (MongoDB service and persisted data preserved)."
