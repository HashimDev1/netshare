[CmdletBinding()]
param(
    [switch]$SetupAdbReverse,
    [string]$DeviceId = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$LocalToolsDir = Join-Path $RootDir 'local-tools'
$PidDir = Join-Path $LocalToolsDir 'pids'
$LogDir = Join-Path $LocalToolsDir 'logs'
$MemuraiExe = Join-Path $LocalToolsDir 'memurai-extract\Memurai\memurai.exe'
$MemuraiCli = Join-Path $LocalToolsDir 'memurai-extract\Memurai\memurai-cli.exe'
$MemuraiConf = Join-Path $LocalToolsDir 'memurai\netshare-memurai.conf'
$MemuraiData = Join-Path $LocalToolsDir 'memurai-data'
$MlVenvPy = Join-Path $RootDir 'ml-service\.venv\Scripts\python.exe'
$MlApp = Join-Path $RootDir 'ml-service\app.py'
$BackendEnv = Join-Path $RootDir 'netshare-backend\.env'

New-Item -ItemType Directory -Force -Path $PidDir, $LogDir, $MemuraiData | Out-Null

function Test-PortListening([int]$Port) {
    $client = New-Object System.Net.Sockets.TcpClient
    try {
        $iar = $client.BeginConnect('127.0.0.1', $Port, $null, $null)
        $connected = $iar.AsyncWaitHandle.WaitOne(250, $false)
        if ($connected -and $client.Connected) {
            $client.EndConnect($iar)
            return $true
        }
        return $false
    } catch {
        return $false
    } finally {
        $client.Dispose()
    }
}

function Write-Ok([string]$Msg) { Write-Host "[OK]   $Msg" -ForegroundColor Green }
function Write-Info([string]$Msg) { Write-Host "[INFO] $Msg" -ForegroundColor Cyan }
function Write-WarnMsg([string]$Msg) { Write-Host "[WARN] $Msg" -ForegroundColor Yellow }

Write-Host "=== NetShare Infrastructure Startup ==="

# 1. MongoDB check
if (Test-PortListening 27017) {
    Write-Ok "MongoDB listening on 127.0.0.1:27017"
} else {
    $svc = Get-Service -Name 'MongoDB' -ErrorAction SilentlyContinue
    if ($svc -and $svc.Status -ne 'Running') {
        Write-Info "Attempting to start Windows MongoDB service..."
        try {
            Start-Service -Name 'MongoDB' -ErrorAction Stop
            Start-Sleep -Seconds 2
            Write-Ok "MongoDB service started on 127.0.0.1:27017"
        } catch {
            Write-WarnMsg "MongoDB is not listening on 27017 and service could not be started automatically: $($_.Exception.Message)"
        }
    } else {
        Write-WarnMsg "MongoDB is not listening on 127.0.0.1:27017. Start MongoDB before starting backend."
    }
}

# 2. Memurai (Redis-compatible server) on 127.0.0.1:6379
if (Test-PortListening 6379) {
    Write-Ok "Redis/Memurai already listening on 127.0.0.1:6379"
} elseif (Test-Path $MemuraiExe) {
    $dataForward = $MemuraiData.Replace('\', '/')
    $confDir = Split-Path -Parent $MemuraiConf
    New-Item -ItemType Directory -Force -Path $confDir | Out-Null
    @"
bind 127.0.0.1
port 6379
appendonly yes
appendfilename "appendonly.aof"
maxmemory-policy noeviction
dir "$dataForward"
"@ | Set-Content -Path $MemuraiConf -Encoding ASCII

    Write-Info "Starting Memurai (Redis-compatible) on 127.0.0.1:6379..."
    $proc = Start-Process -FilePath $MemuraiExe -ArgumentList "`"$MemuraiConf`"" -WindowStyle Hidden -PassThru
    Set-Content -Path (Join-Path $PidDir 'memurai.pid') -Value $proc.Id
    for ($i = 0; $i -lt 15; $i++) {
        if (Test-PortListening 6379) { break }
        Start-Sleep -Milliseconds 300
    }
    if (Test-Path $MemuraiCli) {
        $pong = & $MemuraiCli -h 127.0.0.1 -p 6379 ping 2>$null
        if ($pong -eq 'PONG') {
            Write-Ok "Memurai verified (PING -> PONG, PID=$($proc.Id), AOF persistence active)"
        } else {
            Write-WarnMsg "Memurai started (PID=$($proc.Id)) but PING returned '$pong'"
        }
    }
} else {
    Write-WarnMsg "Memurai binary not found at $MemuraiExe"
}

# 3. Mailpit (Development Email Capture) on 127.0.0.1:1025 & 127.0.0.1:8025
$mailpitCmd = Get-Command mailpit -ErrorAction SilentlyContinue
if ((Test-PortListening 1025) -and (Test-PortListening 8025)) {
    Write-Ok "Mailpit already listening on 127.0.0.1:1025 (SMTP) & 127.0.0.1:8025 (Web UI)"
} elseif ($mailpitCmd) {
    Write-Info "Starting Mailpit on 127.0.0.1:1025 (SMTP) and 127.0.0.1:8025 (Web UI)..."
    $proc = Start-Process -FilePath $mailpitCmd.Source `
        -ArgumentList '--smtp', '127.0.0.1:1025', '--listen', '127.0.0.1:8025' `
        -RedirectStandardOutput (Join-Path $LogDir 'mailpit.out.log') `
        -RedirectStandardError (Join-Path $LogDir 'mailpit.err.log') `
        -WindowStyle Hidden -PassThru
    Set-Content -Path (Join-Path $PidDir 'mailpit.pid') -Value $proc.Id
    $mailpitReady = $false
    for ($i = 0; $i -lt 15; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri 'http://127.0.0.1:8025/api/v1/info' -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) { $mailpitReady = $true; break }
        } catch {}
        Start-Sleep -Milliseconds 300
    }
    if ($mailpitReady) {
        Write-Ok "Mailpit verified (PID=$($proc.Id), Inbox: http://127.0.0.1:8025)"
    } else {
        Write-WarnMsg "Mailpit started (PID=$($proc.Id)) but HTTP API did not respond in time."
    }
} else {
    Write-WarnMsg "Mailpit executable not found in PATH. Install via: winget install axllent.mailpit"
}

# 4. Python ML Ranking Microservice on 127.0.0.1:5001
$mlPort = 5001
if (Test-PortListening $mlPort) {
    Write-Ok "ML Ranking Microservice already listening on 127.0.0.1:$mlPort"
} else {
    $pyCmd = Get-Command py -ErrorAction SilentlyContinue
    $pythonExe = if (Test-Path $MlVenvPy) { $MlVenvPy } elseif ($pyCmd) { $pyCmd.Source } else { $null }
    if ($pythonExe -and (Test-Path $MlApp)) {
        Write-Info "Starting ML Ranking Microservice on 127.0.0.1:$mlPort..."
        $argsList = if ($pythonExe -eq $MlVenvPy) { @("`"$MlApp`"") } else { @('-3.12', "`"$MlApp`"") }
        $proc = Start-Process -FilePath $pythonExe `
            -ArgumentList $argsList `
            -WorkingDirectory (Join-Path $RootDir 'ml-service') `
            -RedirectStandardOutput (Join-Path $LogDir 'ml-service.out.log') `
            -RedirectStandardError (Join-Path $LogDir 'ml-service.err.log') `
            -WindowStyle Hidden -PassThru
        Set-Content -Path (Join-Path $PidDir 'ml-service.pid') -Value $proc.Id
        $mlReady = $false
        for ($i = 0; $i -lt 30; $i++) {
            try {
                $resp = Invoke-RestMethod -Uri "http://127.0.0.1:$mlPort/ready" -TimeoutSec 2
                if ($resp.ready -eq $true -and $resp.modelLoaded -eq $true) {
                    Write-Ok "ML Service verified (PID=$($proc.Id), model=$($resp.modelType) $($resp.modelVersion))"
                    $mlReady = $true
                    break
                }
            } catch {}
            Start-Sleep -Milliseconds 500
        }
        if (-not $mlReady) {
            Write-WarnMsg "ML Service started (PID=$($proc.Id)) but /ready did not report modelLoaded=true in time."
        }
    } else {
        Write-WarnMsg "Python ML environment not found. Run: py -3.12 -m venv --system-site-packages ml-service\.venv"
    }
}

# 5. Optional ADB reverse for USB Android phone
if ($SetupAdbReverse) {
    $adb = 'C:\Android\Sdk\platform-tools\adb.exe'
    if (Test-Path $adb) {
        $devArgs = if ($DeviceId) { @('-s', $DeviceId) } else { @() }
        & $adb @devArgs reverse tcp:8000 tcp:8000 | Out-Null
        if ($LASTEXITCODE -eq 0) {
            Write-Ok "ADB reverse verified: tcp:8000 -> tcp:8000"
        } else {
            Write-WarnMsg "ADB reverse could not be applied (check USB device connection)."
        }
    }
}

# 6. Backend .env summary (never prints secrets)
if (Test-Path $BackendEnv) {
    $envLines = Get-Content $BackendEnv
    $turnMatches = @($envLines | Where-Object { $_ -match '^(WEBRTC_TURN_URL|CLOUDFLARE_TURN_TOKEN_ID)=.+' })
    $turnConfigured = $turnMatches.Count -gt 0
    if (-not $turnConfigured) {
        Write-Info "TURN Relay: direct/STUN mode active (configure WEBRTC_TURN_PROVIDER + credentials in netshare-backend\.env to enable relay verification)."
    } else {
        Write-Ok "TURN Relay configuration detected in netshare-backend\.env."
    }
}

Write-Host ""
Write-Host "Next commands (run in separate terminals if not already running):"
Write-Host "  Backend:  cd netshare-backend; npm start"
Write-Host "  Frontend: cd netshare-frontend; npm run dev"
Write-Host "  Check:    .\check-infrastructure.ps1"
