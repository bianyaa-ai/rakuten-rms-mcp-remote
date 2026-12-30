param([Parameter(Mandatory)][string] $CacheDir)
$ErrorActionPreference = 'Stop'
$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'IWISS-RPP'
$tokenPath = Join-Path $root 'snapshot-ingest.dpapi'
if (!(Test-Path -LiteralPath $tokenPath -PathType Leaf)) { throw 'Existing snapshot intake token is not provisioned.' }
$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$mutex = [Threading.Mutex]::new($false, "Global\IWISS-RPP-Capture-$sid")
$owned = $false
try {
    try { $owned = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $owned = $true }
    if (!$owned) { return }
    $secret = Get-Content -LiteralPath $tokenPath | ConvertTo-SecureString
    $env:RPP_SNAPSHOT_INGEST_TOKEN = [PSCredential]::new('RPP', $secret).GetNetworkCredential().Password
    $loader = Join-Path $PSScriptRoot 'node_modules/tsx/dist/cli.mjs'
    $worker = Join-Path $PSScriptRoot 'capture-worker.ts'
    & node $loader $worker $CacheDir
    exit $LASTEXITCODE
} finally {
    Remove-Item Env:RPP_SNAPSHOT_INGEST_TOKEN -ErrorAction SilentlyContinue
    if ($secret) { $secret.Dispose() }
    if ($owned) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
