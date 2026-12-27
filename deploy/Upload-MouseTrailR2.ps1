#Requires -Version 5.1
<#
.SYNOPSIS
Uploads a published MouseTrail ClickOnce site directory to Cloudflare R2.
.DESCRIPTION
Zero-dependency Windows PowerShell 5.1 uploader using AWS Signature Version 4
(region: auto, service: s3). Skips IIS-only files (web.config and
.mousetrail-site.json), sets explicit Content-Type and Cache-Control headers,
and uploads strictly in atomic ClickOnce cutover order:
  1. .deploy files
  2. .manifest files
  3. index.html and other static assets
  4. MouseTrail.application last
#>
[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$SitePath = (Join-Path $PSScriptRoot 'site-r2'),

    [Parameter(Mandatory = $true)]
    [string]$AccountId,

    [Parameter(Mandatory = $true)]
    [string]$Bucket,

    [Parameter(Mandatory = $true)]
    [string]$AccessKeyId,

    [Parameter(Mandatory = $true)]
    [string]$SecretAccessKey,

    [string]$KeyPrefix = '',

    [uri]$EndpointUrl
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$cleanAccountId = $AccountId.Trim()
$cleanBucket = $Bucket.Trim()
$cleanAccessKey = $AccessKeyId.Trim()
$cleanSecretKey = $SecretAccessKey.Trim()
$cleanPrefix = $KeyPrefix.Trim().Trim('/')

if ([string]::IsNullOrWhiteSpace($cleanAccountId)) {
    throw 'AccountId must not be empty.'
}
if ($cleanBucket -notmatch '^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$') {
    throw 'Bucket must be 3-63 lowercase letters, digits, or hyphens, starting and ending with a letter or digit.'
}
if ([string]::IsNullOrWhiteSpace($cleanAccessKey)) {
    throw 'AccessKeyId must not be empty.'
}
if ([string]::IsNullOrWhiteSpace($cleanSecretKey)) {
    throw 'SecretAccessKey must not be empty.'
}

$resolvedSitePath = [IO.Path]::GetFullPath($SitePath)
if (-not (Test-Path -LiteralPath $resolvedSitePath -PathType Container)) {
    throw "SitePath does not exist: $resolvedSitePath"
}

foreach ($required in @('index.html', 'MouseTrail.application')) {
    if (-not (Test-Path -LiteralPath (Join-Path $resolvedSitePath $required) -PathType Leaf)) {
        throw "Missing required ClickOnce file '$required' in $resolvedSitePath"
    }
}

$appFilesPath = Join-Path $resolvedSitePath 'ApplicationFiles'
if (-not (Test-Path -LiteralPath $appFilesPath -PathType Container)) {
    throw "Missing ApplicationFiles directory in $resolvedSitePath"
}
$manifests = @(Get-ChildItem -LiteralPath $appFilesPath -Recurse -File -Filter '*.manifest')
if ($manifests.Count -eq 0) {
    throw "No .manifest files found under $appFilesPath"
}

if ($EndpointUrl) {
    if ($EndpointUrl.Scheme -notin @('https', 'http')) {
        throw 'EndpointUrl must use http or https.'
    }
    $endpointBase = $EndpointUrl.AbsoluteUri.TrimEnd('/')
} else {
    $endpointBase = "https://$cleanAccountId.r2.cloudflarestorage.com"
}

function ConvertTo-Rfc3986 {
    param([string]$Value)
    $encoded = [Uri]::EscapeDataString($Value)
    return $encoded.Replace('!', '%21').Replace("'", '%27').Replace('(', '%28').Replace(')', '%29').Replace('*', '%2A')
}

function ConvertTo-HexLower {
    param([byte[]]$Bytes)
    $sb = New-Object System.Text.StringBuilder ($Bytes.Length * 2)
    for ($i = 0; $i -lt $Bytes.Length; $i++) {
        [void]$sb.Append($Bytes[$i].ToString('x2'))
    }
    return $sb.ToString()
}

function Get-FileSha256Hex {
    param([string]$FilePath)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($FilePath)
    try {
        $hashBytes = $sha.ComputeHash($stream)
        return ConvertTo-HexLower -Bytes $hashBytes
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Get-StringSha256Hex {
    param([string]$Text)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    try {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($Text)
        return ConvertTo-HexLower -Bytes ($sha.ComputeHash($bytes))
    } finally {
        $sha.Dispose()
    }
}

function Get-HmacSha256Bytes {
    param(
        [byte[]]$Key,
        [string]$Message
    )
    $hmac = [System.Security.Cryptography.HMACSHA256]::new($Key)
    try {
        return $hmac.ComputeHash([System.Text.Encoding]::UTF8.GetBytes($Message))
    } finally {
        $hmac.Dispose()
    }
}

function Get-ObjectMetadata {
    param([string]$Extension)
    switch ($Extension.ToLowerInvariant()) {
        '.deploy' {
            return [pscustomobject]@{
                ContentType  = 'application/octet-stream'
                CacheControl = 'public, max-age=31536000, immutable'
                Phase        = 1
            }
        }
        '.manifest' {
            return [pscustomobject]@{
                ContentType  = 'application/x-ms-manifest'
                CacheControl = 'no-store, no-cache, must-revalidate'
                Phase        = 2
            }
        }
        '.application' {
            return [pscustomobject]@{
                ContentType  = 'application/x-ms-application'
                CacheControl = 'no-store, no-cache, must-revalidate'
                Phase        = 4
            }
        }
        '.html' {
            return [pscustomobject]@{
                ContentType  = 'text/html; charset=utf-8'
                CacheControl = 'no-cache, must-revalidate'
                Phase        = 3
            }
        }
        default {
            return [pscustomobject]@{
                ContentType  = 'application/octet-stream'
                CacheControl = 'no-cache'
                Phase        = 3
            }
        }
    }
}

$skipNames = @('web.config', '.mousetrail-site.json')
$sitePrefixLen = $resolvedSitePath.TrimEnd('\', '/').Length

$uploadPlan = @(
    Get-ChildItem -LiteralPath $resolvedSitePath -Recurse -File | ForEach-Object {
        $file = $_
        if ($skipNames -contains $file.Name.ToLowerInvariant()) {
            return
        }
        $rel = $file.FullName.Substring($sitePrefixLen).TrimStart('\', '/').Replace('\', '/')
        $objectKey = if ([string]::IsNullOrEmpty($cleanPrefix)) { $rel } else { "$cleanPrefix/$rel" }
        $meta = Get-ObjectMetadata -Extension $file.Extension
        $isEntryApp = ($rel -ieq 'MouseTrail.application')
        $phase = if ($isEntryApp) { 4 } else { $meta.Phase }
        [pscustomobject]@{
            FullName     = $file.FullName
            RelativePath = $rel
            ObjectKey    = $objectKey
            ContentType  = $meta.ContentType
            CacheControl = $meta.CacheControl
            Phase        = $phase
            Size         = $file.Length
        }
    } | Sort-Object -Property Phase, ObjectKey
)

if ($uploadPlan.Count -eq 0) {
    throw "No eligible files found to upload in $resolvedSitePath"
}

[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12
Add-Type -AssemblyName System.Net.Http

$region = 'auto'
$service = 's3'
$encodedBucket = ConvertTo-Rfc3986 -Value $cleanBucket
$httpClient = [System.Net.Http.HttpClient]::new()
$httpClient.Timeout = [TimeSpan]::FromMinutes(10)

try {
    $uploadedCount = 0
    foreach ($entry in $uploadPlan) {
        $encodedSegments = @($entry.ObjectKey.Split('/') | ForEach-Object { ConvertTo-Rfc3986 -Value $_ })
        $canonicalUri = '/' + $encodedBucket + '/' + ($encodedSegments -join '/')
        $targetUrl = $endpointBase + $canonicalUri
        $targetUri = [Uri]$targetUrl
        $hostHeader = if ($targetUri.IsDefaultPort) { $targetUri.Host } else { "$($targetUri.Host):$($targetUri.Port)" }

        if (-not $PSCmdlet.ShouldProcess("r2://$cleanBucket/$($entry.ObjectKey)", "PUT $($entry.Size) bytes ($($entry.ContentType); Cache-Control: $($entry.CacheControl))")) {
            continue
        }

        $payloadHash = Get-FileSha256Hex -FilePath $entry.FullName
        $utcNow = [DateTime]::UtcNow
        $amzDate = $utcNow.ToString("yyyyMMdd'T'HHmmss'Z'", [System.Globalization.CultureInfo]::InvariantCulture)
        $dateStamp = $utcNow.ToString('yyyyMMdd', [System.Globalization.CultureInfo]::InvariantCulture)

        $canonicalHeaders = "host:$hostHeader`nx-amz-content-sha256:$payloadHash`nx-amz-date:$amzDate`n"
        $signedHeaders = 'host;x-amz-content-sha256;x-amz-date'
        $canonicalRequest = "PUT`n$canonicalUri`n`n$canonicalHeaders`n$signedHeaders`n$payloadHash"
        $canonicalRequestHash = Get-StringSha256Hex -Text $canonicalRequest

        $credentialScope = "$dateStamp/$region/$service/aws4_request"
        $stringToSign = "AWS4-HMAC-SHA256`n$amzDate`n$credentialScope`n$canonicalRequestHash"

        $kSecret = [System.Text.Encoding]::UTF8.GetBytes("AWS4$cleanSecretKey")
        $kDate = Get-HmacSha256Bytes -Key $kSecret -Message $dateStamp
        $kRegion = Get-HmacSha256Bytes -Key $kDate -Message $region
        $kService = Get-HmacSha256Bytes -Key $kRegion -Message $service
        $kSigning = Get-HmacSha256Bytes -Key $kService -Message 'aws4_request'
        $signature = ConvertTo-HexLower -Bytes (Get-HmacSha256Bytes -Key $kSigning -Message $stringToSign)

        $authHeader = "AWS4-HMAC-SHA256 Credential=$cleanAccessKey/$credentialScope, SignedHeaders=$signedHeaders, Signature=$signature"

        $request = [System.Net.Http.HttpRequestMessage]::new([System.Net.Http.HttpMethod]::Put, $targetUri)
        $fileStream = $null
        try {
            $fileStream = [System.IO.File]::OpenRead($entry.FullName)
            $content = [System.Net.Http.StreamContent]::new($fileStream)
            $content.Headers.ContentType = [System.Net.Http.Headers.MediaTypeHeaderValue]::Parse($entry.ContentType)
            $request.Content = $content
            $request.Headers.Host = $hostHeader
            [void]$request.Headers.TryAddWithoutValidation('x-amz-content-sha256', $payloadHash)
            [void]$request.Headers.TryAddWithoutValidation('x-amz-date', $amzDate)
            [void]$request.Headers.TryAddWithoutValidation('Authorization', $authHeader)
            [void]$request.Headers.TryAddWithoutValidation('Cache-Control', $entry.CacheControl)

            Write-Host "Uploading [$($entry.Phase)/4] $($entry.ObjectKey) ($($entry.Size) bytes) ..."
            $response = $httpClient.SendAsync($request).GetAwaiter().GetResult()
            try {
                if (-not $response.IsSuccessStatusCode) {
                    $statusInt = [int]$response.StatusCode
                    $reason = $response.ReasonPhrase
                    $bodyText = $response.Content.ReadAsStringAsync().GetAwaiter().GetResult()
                    if ($bodyText.Length -gt 600) {
                        $bodyText = $bodyText.Substring(0, 600) + '...'
                    }
                    throw "R2 upload failed for '$($entry.ObjectKey)' (HTTP $statusInt $reason): $bodyText"
                }
            } finally {
                $response.Dispose()
            }
            $uploadedCount++
        } finally {
            $request.Dispose()
            if ($fileStream) {
                $fileStream.Dispose()
            }
        }
    }

    if ($uploadedCount -gt 0) {
        Write-Output "Uploaded $uploadedCount ClickOnce files to Cloudflare R2 bucket '$cleanBucket'."
    }
} finally {
    $httpClient.Dispose()
}
