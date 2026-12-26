#Requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)]
    [string]$RelayUrl,

    [Parameter(Mandatory = $true)]
    [string]$StreamKey,

    [string]$LocalUrl = 'http://127.0.0.1:8765',

    [string]$Token,

    [ValidateRange(50, 10000)]
    [int]$IntervalMs = 200,

    [string]$ProfileName
)

$ErrorActionPreference = 'Stop'

$relayBase = $RelayUrl.Trim().TrimEnd('/')
$localBase = $LocalUrl.Trim().TrimEnd('/')
$cleanKey = $StreamKey.Trim()

if ($relayBase -notmatch '^https?://') {
    throw 'RelayUrl must start with http:// or https://.'
}
if ($cleanKey.Length -lt 16 -or $cleanKey.Length -gt 128 -or $cleanKey -match '\s') {
    throw 'StreamKey must be 16-128 characters with no whitespace.'
}

function Get-MouseTrailToken {
    param([string]$BaseUrl)
    $page = Invoke-WebRequest -UseBasicParsing -Uri $BaseUrl -TimeoutSec 5
    if ($page.Content -match "const token='([^']+)'") {
        return $matches[1]
    }
    throw "Could not discover X-MouseTrail-Token from $BaseUrl. Make sure MouseTrail.exe is running."
}

$activeToken = $Token
if ([string]::IsNullOrWhiteSpace($activeToken)) {
    Write-Host "Discovering session token from $localBase ..."
    $activeToken = Get-MouseTrailToken -BaseUrl $localBase
}

$localHeaders = @{ 'X-MouseTrail-Token' = $activeToken }
$relayHeaders = @{ 'X-Stream-Key' = $cleanKey }
$ingestUrl = "$relayBase/api/ingest"
$stateUrl = "$localBase/api/state"

$announcedChannel = $false
$backoffMs = $IntervalMs
$maxBackoffMs = 5000

Write-Host "Streaming MouseTrail telemetry from $localBase to $relayBase (interval ${IntervalMs}ms). Press Ctrl+C to stop."

try {
    while ($true) {
        try {
            $state = Invoke-RestMethod -Uri $stateUrl -Headers $localHeaders -Method Get -TimeoutSec 5
            if (-not [string]::IsNullOrWhiteSpace($ProfileName)) {
                Add-Member -InputObject $state -NotePropertyName 'profile' -NotePropertyValue $ProfileName -Force
            }
            $json = $state | ConvertTo-Json -Depth 8 -Compress
            $bodyBytes = [System.Text.Encoding]::UTF8.GetBytes($json)

            $result = Invoke-RestMethod -Uri $ingestUrl -Headers $relayHeaders -Method Post -ContentType 'application/json; charset=utf-8' -Body $bodyBytes -TimeoutSec 10

            if (-not $announcedChannel -and $result -and $result.channelId) {
                $embedUrl = "$relayBase/?source=stream&channel=$($result.channelId)&embed=1"
                Write-Host "Live relay connected! Channel ID: $($result.channelId)"
                Write-Host "Google Sites Full Page Embed URL: $embedUrl"
                $announcedChannel = $true
            }

            $backoffMs = $IntervalMs
            Start-Sleep -Milliseconds $IntervalMs
        } catch {
            $message = $_.Exception.Message
            Write-Warning "Stream relay warning: $message"

            if ($message -match '403' -and [string]::IsNullOrWhiteSpace($Token)) {
                try {
                    $activeToken = Get-MouseTrailToken -BaseUrl $localBase
                    $localHeaders['X-MouseTrail-Token'] = $activeToken
                    Write-Host 'Refreshed local MouseTrail session token.'
                } catch {
                    Write-Warning "Token refresh failed: $($_.Exception.Message)"
                }
            }

            $backoffMs = [Math]::Min($maxBackoffMs, [Math]::Max($IntervalMs, $backoffMs * 2))
            Start-Sleep -Milliseconds $backoffMs
        }
    }
} finally {
    Write-Host 'MouseTrail stream bridge stopped.'
}
