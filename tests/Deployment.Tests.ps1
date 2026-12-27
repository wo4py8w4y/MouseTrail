BeforeAll {
    $repo = Split-Path -Parent $PSScriptRoot
    $installer = Join-Path $repo 'deploy/Install-MouseTrailIIS.ps1'
}

Describe 'PowerShell deployment validation' {
    It 'parses all deployment scripts without errors' {
        foreach ($file in Get-ChildItem (Join-Path $repo 'deploy') -Filter '*.ps1') {
            $tokens = $null
            $parseErrors = $null
            [void][Management.Automation.Language.Parser]::ParseFile($file.FullName, [ref]$tokens, [ref]$parseErrors)
            @($parseErrors).Count | Should -Be 0 -Because "$($file.Name) must parse in this PowerShell version"
        }
    }

    Context 'Installer path and ownership checks' {
        BeforeEach {
            $source = Join-Path $TestDrive ([guid]::NewGuid().ToString())
            $destination = Join-Path $TestDrive ([guid]::NewGuid().ToString())
            New-Item -ItemType Directory -Path $source | Out-Null
            foreach ($file in @('index.html','web.config','MouseTrail.application')) {
                Set-Content (Join-Path $source $file) 'fixture'
            }
        }

        It 'validates an empty target with WhatIf without creating files' {
            { & $installer -SourcePath $source -PhysicalPath $destination -SiteName PesterMouseTrail -Protocol Http -Port 18888 -WhatIf } | Should -Not -Throw
            Test-Path -LiteralPath $destination | Should -BeFalse
        }

        It 'rejects a destination inside the source' {
            { & $installer -SourcePath $source -PhysicalPath (Join-Path $source 'child') -WhatIf } | Should -Throw '*must not overlap*'
        }

        It 'rejects an unmanaged nonempty directory and preserves its file' {
            New-Item -ItemType Directory -Path $destination | Out-Null
            $existing = Join-Path $destination 'existing.txt'
            Set-Content $existing 'keep this'
            { & $installer -SourcePath $source -PhysicalPath $destination -WhatIf } | Should -Throw '*not a MouseTrail-managed*'
            (Get-Content $existing -Raw).Trim() | Should -Be 'keep this'
        }

        It 'rejects a folder owned by another website' {
            New-Item -ItemType Directory -Path $destination | Out-Null
            Set-Content (Join-Path $destination '.mousetrail-site.json') '{"SiteName":"AnotherWebsite"}'
            { & $installer -SourcePath $source -PhysicalPath $destination -SiteName PesterMouseTrail -WhatIf } | Should -Throw '*belongs to another site*'
        }

        It 'rejects a missing published manifest' {
            Remove-Item -LiteralPath (Join-Path $source 'MouseTrail.application')
            { & $installer -SourcePath $source -PhysicalPath $destination -WhatIf } | Should -Throw '*Missing MouseTrail.application*'
        }

        It 'rejects an invalid port before making changes' {
            { & $installer -SourcePath $source -PhysicalPath $destination -Port 65536 -WhatIf } | Should -Throw
            Test-Path -LiteralPath $destination | Should -BeFalse
        }
    }

    It 'allows the install page and ClickOnce downloads in the IIS template' {
        [xml]$config = Get-Content (Join-Path $repo 'deploy/site-template/web.config') -Raw
        $rules = $config.configuration.'system.webServer'.security.requestFiltering.fileExtensions.add
        foreach ($extension in @('.','.html','.application','.manifest','.deploy')) {
            @($rules | Where-Object { $_.fileExtension -eq $extension -and $_.allowed -eq 'true' }).Count | Should -Be 1
        }
        $mime = $config.configuration.'system.webServer'.staticContent.mimeMap
        ($mime | Where-Object fileExtension -eq '.application').mimeType | Should -Be 'application/x-ms-application'
        ($mime | Where-Object fileExtension -eq '.manifest').mimeType | Should -Be 'application/x-ms-manifest'
        ($mime | Where-Object fileExtension -eq '.deploy').mimeType | Should -Be 'application/octet-stream'
    }

    Context 'Cloudflare R2 ClickOnce uploader' {
        BeforeEach {
            $r2Uploader = Join-Path $repo 'deploy/Upload-MouseTrailR2.ps1'
            $r2Site = Join-Path $TestDrive ([guid]::NewGuid().ToString())
            $verDir = Join-Path $r2Site 'ApplicationFiles/2.0.0.0'
            New-Item -ItemType Directory -Path $verDir -Force | Out-Null
            Set-Content -LiteralPath (Join-Path $verDir 'MouseTrail.exe.deploy') 'fake-exe-payload' -NoNewline
            Set-Content -LiteralPath (Join-Path $verDir 'MouseTrail.exe.manifest') '<manifest/>' -NoNewline
            Set-Content -LiteralPath (Join-Path $r2Site 'index.html') '<html>install</html>' -NoNewline
            Set-Content -LiteralPath (Join-Path $r2Site 'web.config') '<configuration/>' -NoNewline
            Set-Content -LiteralPath (Join-Path $r2Site 'MouseTrail.application') '<application/>' -NoNewline
        }

        It 'validates a fixture ClickOnce site with WhatIf without uploading' {
            {
                & $r2Uploader `
                    -SitePath $r2Site `
                    -AccountId 'testaccount123' `
                    -Bucket 'mousetrail-test' `
                    -AccessKeyId 'test-access-key' `
                    -SecretAccessKey 'test-secret-key' `
                    -EndpointUrl 'http://127.0.0.1:19999' `
                    -WhatIf
            } | Should -Not -Throw
        }

        It 'uploads ClickOnce files in atomic order with MIME, cache headers, and SigV4' {
            $tcp = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
            $tcp.Start()
            $port = $tcp.LocalEndpoint.Port
            $tcp.Stop()

            $prefix = "http://127.0.0.1:$port/"
            $listener = [Net.HttpListener]::new()
            $listener.Prefixes.Add($prefix)
            $listener.Start()

            $captured = [System.Collections.Concurrent.ConcurrentQueue[psobject]]::new()
            $ps = [PowerShell]::Create()
            $null = $ps.AddScript({
                param($Listener, $Queue)
                while ($Listener.IsListening) {
                    try {
                        $ctx = $Listener.GetContext()
                    } catch {
                        break
                    }
                    try {
                        $ms = [IO.MemoryStream]::new()
                        $ctx.Request.InputStream.CopyTo($ms)
                        $bodyBytes = $ms.ToArray()
                        $ms.Dispose()

                        $sha = [Security.Cryptography.SHA256]::Create()
                        try {
                            $hashBytes = $sha.ComputeHash($bodyBytes)
                        } finally {
                            $sha.Dispose()
                        }
                        $sb = [Text.StringBuilder]::new($hashBytes.Length * 2)
                        for ($i = 0; $i -lt $hashBytes.Length; $i++) {
                            [void]$sb.Append($hashBytes[$i].ToString('x2'))
                        }

                        $Queue.Enqueue([pscustomobject]@{
                            Method       = $ctx.Request.HttpMethod
                            RawUrl       = $ctx.Request.RawUrl
                            ContentType  = $ctx.Request.ContentType
                            CacheControl = $ctx.Request.Headers['Cache-Control']
                            Auth         = $ctx.Request.Headers['Authorization']
                            AmzSha256    = $ctx.Request.Headers['x-amz-content-sha256']
                            AmzDate      = $ctx.Request.Headers['x-amz-date']
                            BodySha256   = $sb.ToString()
                        })

                        $ctx.Response.StatusCode = 200
                        $ctx.Response.OutputStream.Close()
                    } catch {
                        try { $ctx.Response.StatusCode = 500; $ctx.Response.OutputStream.Close() } catch {}
                    }
                }
            }).AddArgument($listener).AddArgument($captured)
            $async = $ps.BeginInvoke()

            try {
                & $r2Uploader `
                    -SitePath $r2Site `
                    -AccountId 'testaccount123' `
                    -Bucket 'mousetrail-test' `
                    -AccessKeyId 'test-access-key' `
                    -SecretAccessKey 'test-secret-key' `
                    -KeyPrefix 'install' `
                    -EndpointUrl "http://127.0.0.1:$port"
            } finally {
                $listener.Stop()
                $listener.Close()
                try { $ps.EndInvoke($async) | Out-Null } catch {}
                $ps.Dispose()
            }

            $requests = @($captured.ToArray())
            $requests.Count | Should -Be 4

            $expectedPaths = @(
                '/mousetrail-test/install/ApplicationFiles/2.0.0.0/MouseTrail.exe.deploy',
                '/mousetrail-test/install/ApplicationFiles/2.0.0.0/MouseTrail.exe.manifest',
                '/mousetrail-test/install/index.html',
                '/mousetrail-test/install/MouseTrail.application'
            )
            @($requests | ForEach-Object { $_.RawUrl }) | Should -Be $expectedPaths
            @($requests | Where-Object { $_.RawUrl -like '*web.config*' }).Count | Should -Be 0

            $requests[0].ContentType | Should -Be 'application/octet-stream'
            $requests[0].CacheControl | Should -Be 'public, max-age=31536000, immutable'

            $requests[1].ContentType | Should -Be 'application/x-ms-manifest'
            $requests[1].CacheControl | Should -Be 'no-store, no-cache, must-revalidate'

            $requests[2].ContentType | Should -Be 'text/html; charset=utf-8'
            $requests[2].CacheControl | Should -Be 'no-cache, must-revalidate'

            $requests[3].ContentType | Should -Be 'application/x-ms-application'
            $requests[3].CacheControl | Should -Be 'no-store, no-cache, must-revalidate'

            foreach ($req in $requests) {
                $req.Method | Should -Be 'PUT'
                $req.Auth | Should -Match '^AWS4-HMAC-SHA256 Credential=test-access-key/\d{8}/auto/s3/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-date, Signature=[0-9a-f]{64}$'
                $req.AmzDate | Should -Match '^\d{8}T\d{6}Z$'
                $req.AmzSha256 | Should -Be $req.BodySha256
            }
        }
    }
}
