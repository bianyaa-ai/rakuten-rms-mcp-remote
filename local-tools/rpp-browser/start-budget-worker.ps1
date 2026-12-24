param(
  [switch] $SetBridgeToken,
  [Uri] $BridgeUrl,
  [string] $Shop,
  [string] $CampaignId,
  [int] $MaxYen
)

$ErrorActionPreference = 'Stop'
$privateRoot = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'IWISS-RPP'
$tokenFile = Join-Path $privateRoot 'budget-bridge.dpapi'
if ($SetBridgeToken) {
  if (Test-Path -LiteralPath $tokenFile) { throw 'A DPAPI token is already provisioned.' }
  New-Item -ItemType Directory -Path $privateRoot -Force | Out-Null
  $secret = Read-Host 'Existing RPP budget bridge token' -AsSecureString
  if ($secret.Length -lt 32) { throw 'Invalid bridge token length.' }
  $secret | ConvertFrom-SecureString | Set-Content -LiteralPath $tokenFile
  return
}
if (!$BridgeUrl -or $BridgeUrl.Scheme -ne 'https' -or $BridgeUrl.UserInfo -or
    $BridgeUrl.PathAndQuery -ne '/' -or $BridgeUrl.Fragment -or !$Shop -or $CampaignId -notmatch '^\d+$' -or $MaxYen -lt 1) {
  throw 'Provide the HTTPS bridge origin, RMS shop, campaign ID, and ceiling.'
}
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$worker = Join-Path $repoRoot 'dist/rpp/windows-budget-worker.js'
if (!(Test-Path -LiteralPath $worker -PathType Leaf)) { throw 'Build the worker first.' }

$sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
$mutex = [Threading.Mutex]::new($false, "Global\IWISS-RPP-Budget-$sid")
$owned = $false
try {
  try { $owned = $mutex.WaitOne(0) }
  catch [Threading.AbandonedMutexException] { $owned = $true }
  if (!$owned) { return }
  $secret = Get-Content -LiteralPath $tokenFile | ConvertTo-SecureString
  $credential = [PSCredential]::new('RPP', $secret)
  $env:RPP_BUDGET_BRIDGE_TOKEN = $credential.GetNetworkCredential().Password
  $env:RPP_BRIDGE_URL = $BridgeUrl.GetLeftPart([UriPartial]::Authority)
  $env:RPP_BUDGET_SHOP = $Shop
  $env:RPP_BUDGET_CAMPAIGN_ID = $CampaignId
  $env:RPP_BUDGET_MAX_YEN = [string] $MaxYen
  $env:RPP_BUDGET_ALLOW_WRITE = '0'
  # Only fixed worker messages go to this local file. Do not redirect verbose Playwright diagnostics.
  $statusLog = Join-Path $privateRoot 'budget-worker.log'
  if ((Test-Path -LiteralPath $statusLog) -and (Get-Item -LiteralPath $statusLog).Length -gt 1MB) {
    Move-Item -LiteralPath $statusLog -Destination (Join-Path $privateRoot 'budget-worker.previous.log') -Force
  }
  & node $worker --wait-for-rms 2>$null | Add-Content -LiteralPath $statusLog
  if ($LASTEXITCODE -ne 0) {
    Add-Content -LiteralPath $statusLog -Value ("{0} worker_stopped exit={1}" -f [DateTime]::UtcNow.ToString('o'), $LASTEXITCODE)
    exit $LASTEXITCODE
  }
}
finally {
  Remove-Item Env:RPP_BUDGET_BRIDGE_TOKEN -ErrorAction SilentlyContinue
  if ($owned) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
