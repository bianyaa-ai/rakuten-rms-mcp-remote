param([switch]$HtmlDraft)
$ErrorActionPreference = 'Stop'
$root = Join-Path $PSScriptRoot '../..'
Push-Location $root
try {
    if (-not (Get-Command node -ErrorAction SilentlyContinue)) { throw 'Node.js 22 is required.' }
    if (-not (Test-Path 'dist/rmail/worker.js')) { throw 'Run npm ci and npm run build first.' }
    $url = Read-Host 'Development bridge HTTPS origin (no /mcp)'
    $parsed = [Uri]$url
    if (-not $parsed.IsAbsoluteUri -or $parsed.Scheme -ne 'https' -or $parsed.UserInfo -or $parsed.AbsolutePath -ne '/' -or $parsed.Query -or $parsed.Fragment) { throw 'Invalid HTTPS origin.' }
    $secret = Read-Host 'R-Mail bridge token' -AsSecureString
    $ptr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secret)
    try { $env:RMAIL_BRIDGE_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($ptr) }
    finally { [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($ptr) }
    $env:RMAIL_BRIDGE_URL = $parsed.GetLeftPart([UriPartial]::Authority)
    $env:RMAIL_ALLOW_DRAFT = '0'
    $env:RMAIL_ALLOW_HTML_DRAFT = if ($HtmlDraft) { '1' } else { '0' }
    node dist/rmail/worker.js
    if ($LASTEXITCODE -ne 0) { throw 'Worker stopped. Check login and connection.' }
} finally {
    Remove-Item Env:RMAIL_BRIDGE_TOKEN,Env:RMAIL_BRIDGE_URL,Env:RMAIL_ALLOW_DRAFT,Env:RMAIL_ALLOW_HTML_DRAFT -ErrorAction SilentlyContinue
    Pop-Location
}
