[CmdletBinding()]
param(
    [string]$DeviceId = '10b0eae2',
    [string]$AdbPath = 'C:\Android\sdk\platform-tools\adb.exe',
    [uri]$BackendOrigin = 'http://127.0.0.1:8000',
    [switch]$Watch,
    [ValidateRange(2, 60)]
    [int]$WatchIntervalSeconds = 4
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Write-Step([string]$Message) {
    Write-Host "[$(Get-Date -Format 'HH:mm:ss')] $Message"
}

function Test-BackendEndpoint([string]$Path) {
    $uri = [uri]::new($BackendOrigin, $Path)
    try {
        $response = Invoke-WebRequest -Uri $uri -UseBasicParsing -TimeoutSec 5
        return [pscustomobject]@{
            Success = $response.StatusCode -ge 200 -and $response.StatusCode -lt 300
            Status  = [int]$response.StatusCode
            Uri     = $uri.AbsoluteUri
            Detail  = $response.Content
        }
    }
    catch {
        $status = 0
        if ($null -ne $_.Exception.Response) {
            $status = [int]$_.Exception.Response.StatusCode
        }
        return [pscustomobject]@{
            Success = $false
            Status  = $status
            Uri     = $uri.AbsoluteUri
            Detail  = $_.Exception.Message
        }
    }
}

function Get-AuthorizedDevice {
    $lines = & $AdbPath devices 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "ADB failed: $($lines -join ' ')"
    }

    $entries = @($lines | Select-Object -Skip 1 | Where-Object { $_ -match '\S' })
    $match = $entries | Where-Object { $_ -match "^$([regex]::Escape($DeviceId))\s+device$" }
    if ($match) { return $DeviceId }

    $state = $entries | Where-Object { $_ -match "^$([regex]::Escape($DeviceId))\s+" }
    if ($state) {
        throw "Android device $DeviceId is connected but not authorized: $state"
    }
    throw "Authorized Android device $DeviceId was not found. Check USB debugging and the cable."
}

function Restore-AdbReverse {
    $serial = Get-AuthorizedDevice
    $output = & $AdbPath -s $serial reverse tcp:8000 tcp:8000 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "Could not create ADB reverse mapping: $($output -join ' ')"
    }

    $mappings = @(& $AdbPath -s $serial reverse --list 2>&1)
    if ($LASTEXITCODE -ne 0 -or -not ($mappings -match 'tcp:8000\s+tcp:8000')) {
        throw "ADB reverse command returned successfully, but tcp:8000 mapping was not verified."
    }
    Write-Step "ADB reverse verified for ${serial}: tcp:8000 -> tcp:8000"

    $deviceHealth = & $AdbPath -s $serial shell curl -fsS --max-time 5 http://127.0.0.1:8000/health/live 2>&1
    if ($LASTEXITCODE -ne 0) {
        throw "The phone cannot reach the reversed backend health endpoint: $($deviceHealth -join ' ')"
    }
    Write-Step 'Phone-to-backend liveness probe passed.'
}

if (-not (Test-Path -LiteralPath $AdbPath -PathType Leaf)) {
    throw "ADB executable was not found at $AdbPath"
}

$live = Test-BackendEndpoint '/health/live'
if (-not $live.Success) {
    throw "Backend liveness failed at $($live.Uri) (HTTP $($live.Status)): $($live.Detail)"
}
Write-Step "Backend liveness passed (HTTP $($live.Status))."

$ready = Test-BackendEndpoint '/health/ready'
if (-not $ready.Success) {
    throw "Backend is alive but not ready at $($ready.Uri) (HTTP $($ready.Status)): $($ready.Detail)"
}
Write-Step "Backend readiness passed (HTTP $($ready.Status))."

Restore-AdbReverse

if (-not $Watch) {
    Write-Step 'NetShare USB development connection is ready.'
    exit 0
}

Write-Step "Watching for USB reconnection every $WatchIntervalSeconds seconds. Press Ctrl+C to stop."
$wasConnected = $true
while ($true) {
    Start-Sleep -Seconds $WatchIntervalSeconds
    try {
        [void](Get-AuthorizedDevice)
        if (-not $wasConnected) {
            Write-Step 'Authorized phone reconnected; restoring reverse mapping.'
        }
        $mappings = @(& $AdbPath -s $DeviceId reverse --list 2>$null)
        if (-not ($mappings -match 'tcp:8000\s+tcp:8000')) {
            Restore-AdbReverse
        }
        $wasConnected = $true
    }
    catch {
        if ($wasConnected) {
            Write-Warning $_.Exception.Message
        }
        $wasConnected = $false
    }
}
