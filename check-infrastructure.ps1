[CmdletBinding()]
param(
    [uri]$BackendOrigin = 'http://127.0.0.1:8000',
    [uri]$FrontendOrigin = 'http://127.0.0.1:5173'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'SilentlyContinue'

$RootDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$MemuraiCli = Join-Path $RootDir 'local-tools\memurai-extract\Memurai\memurai-cli.exe'
$Adb = 'C:\Android\Sdk\platform-tools\adb.exe'

function Report-Check([string]$Name, [bool]$Ok, [string]$Detail) {
    $tag = if ($Ok) { '[OK]  ' } else { '[DOWN]' }
    $color = if ($Ok) { 'Green' } else { 'Yellow' }
    Write-Host ("{0} {1,-26} {2}" -f $tag, $Name, $Detail) -ForegroundColor $color
}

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

Write-Host "=== NetShare Infrastructure Health Check ==="

# 1. MongoDB
$mongoUp = Test-PortListening 27017
Report-Check 'MongoDB (27017)' $mongoUp $(if ($mongoUp) { 'Listening on 127.0.0.1:27017' } else { 'Not listening' })

# 2. Redis / Memurai
$redisUp = Test-PortListening 6379
$redisPong = if ((Test-Path $MemuraiCli) -and $redisUp) { & $MemuraiCli -h 127.0.0.1 -p 6379 ping } else { '' }
$memPolicy = if ((Test-Path $MemuraiCli) -and $redisPong -eq 'PONG') { (& $MemuraiCli -h 127.0.0.1 -p 6379 config get maxmemory-policy) -join ':' } else { '' }
Report-Check 'Redis / Memurai (6379)' ($redisPong -eq 'PONG') $(if ($redisPong -eq 'PONG') { "PONG ($memPolicy)" } else { 'Unavailable' })

# 3. Mailpit
$mailpitOk = $false
$mailpitDetail = 'Unavailable'
try {
    $mp = Invoke-RestMethod -Uri 'http://127.0.0.1:8025/api/v1/info' -TimeoutSec 2
    $mailpitOk = $true
    $mailpitDetail = "v$($mp.Version) (SMTP 127.0.0.1:1025, Messages: $($mp.Messages))"
} catch {}
Report-Check 'Mailpit (1025/8025)' $mailpitOk $mailpitDetail

# 4. ML Service
$mlOk = $false
$mlDetail = 'Unavailable'
try {
    $ml = Invoke-RestMethod -Uri 'http://127.0.0.1:5001/ready' -TimeoutSec 2
    $mlOk = ($ml.ready -eq $true -and $ml.modelLoaded -eq $true)
    $mlDetail = "ready=$($ml.ready), model=$($ml.modelType) $($ml.modelVersion)"
} catch {}
Report-Check 'ML Service (5001)' $mlOk $mlDetail

# 5. Backend /health/live & /health/ready
$liveOk = $false
$liveDetail = 'Offline'
try {
    $live = Invoke-RestMethod -Uri "$($BackendOrigin.AbsoluteUri.TrimEnd('/'))/health/live" -TimeoutSec 2
    $liveOk = ($live.status -eq 'alive')
    $liveDetail = "uptime=$($live.uptimeSeconds)s"
} catch {}
Report-Check 'Backend Liveness (8000)' $liveOk $liveDetail

$readyOk = $false
$readyDetail = 'Offline'
try {
    $ready = Invoke-RestMethod -Uri "$($BackendOrigin.AbsoluteUri.TrimEnd('/'))/health/ready" -TimeoutSec 3
    $readyOk = ($null -ne $ready.status)
    $readyDetail = "status=$($ready.status), redis=$($ready.integrations.redis), ml=$($ready.integrations.ml), smtp=$($ready.integrations.smtp), turn=$($ready.integrations.turn)"
} catch {
    if ($_.Exception.Response) {
        try {
            $reader = New-Object System.IO.StreamReader($_.Exception.Response.GetResponseStream())
            $rawBody = $reader.ReadToEnd()
            $ready = $rawBody | ConvertFrom-Json
            $readyDetail = "HTTP $([int]$_.Exception.Response.StatusCode) status=$($ready.status)"
        } catch {}
    }
}
Report-Check 'Backend Readiness' $readyOk $readyDetail

# 6. Frontend
$feUp = Test-PortListening 5173
Report-Check 'Frontend Dev (5173)' $feUp $(if ($feUp) { "Listening on $($FrontendOrigin.AbsoluteUri)" } else { 'Not listening' })

# 7. ADB Reverse
if (Test-Path $Adb) {
    $devs = (& $Adb devices | Select-Object -Skip 1 | Where-Object { $_ -match '\tdevice$' })
    $rev = if ($devs) { (& $Adb reverse --list) -join ', ' } else { 'No USB device connected' }
    Report-Check 'ADB Reverse (tcp:8000)' ($rev -match 'tcp:8000') $rev
}
