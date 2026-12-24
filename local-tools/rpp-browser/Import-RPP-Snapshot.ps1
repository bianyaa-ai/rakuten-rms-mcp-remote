Add-Type -AssemblyName System.Windows.Forms
$ErrorActionPreference = 'Stop'

$picker = [Windows.Forms.OpenFileDialog]::new()
$picker.Title = 'Select the RPP export manifest'
$picker.Filter = 'RPP export manifest (*.json)|*.json'
try {
  if ($picker.ShowDialog() -ne [Windows.Forms.DialogResult]::OK) { return }
  $manifest = $picker.FileName
} finally { $picker.Dispose() }

$project = $PSScriptRoot
$tsx = Join-Path $project 'node_modules/tsx/dist/cli.mjs'
$cli = Join-Path $project 'snapshot-upload.ts'
if (!(Test-Path -LiteralPath $tsx -PathType Leaf)) {
  [void][Windows.Forms.MessageBox]::Show('Install the existing RPP helper dependencies before importing.', 'RPP')
  exit 1
}

$preview = & node $tsx $cli --manual --dry-run $manifest 2>$null
if ($LASTEXITCODE -ne 0) {
  [void][Windows.Forms.MessageBox]::Show('Local validation failed. Check the five original files, period and history times.', 'RPP')
  exit 1
}
$verified = $preview | ConvertFrom-Json
$summary = '{0}: {1} - {2}. Validation passed for five files. Send to the existing Railway service?' -f $verified.shop, $verified.period.start, $verified.period.end
if ([Windows.Forms.MessageBox]::Show($summary, 'RPP', [Windows.Forms.MessageBoxButtons]::YesNo) -ne [Windows.Forms.DialogResult]::Yes) { return }

$root = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'IWISS-RPP'
$tokenFile = Join-Path $root 'snapshot-ingest.dpapi'
if (!(Test-Path -LiteralPath $tokenFile)) {
  $token = Read-Host 'Enter the existing RPP snapshot intake token (masked)' -AsSecureString
  if ($token.Length -ne 64) { throw 'Invalid token length.' }
  $credentials = [PSCredential]::new('RPP', $token)
  if ($credentials.GetNetworkCredential().Password -cnotmatch '^[a-f0-9]{64}$') { throw 'Invalid token format.' }
  New-Item -ItemType Directory -Path $root -Force | Out-Null
  $encrypted = ConvertFrom-SecureString $token
  $file = [IO.File]::Open($tokenFile, [IO.FileMode]::CreateNew)
  try {
    $bytes = [Text.Encoding]::ASCII.GetBytes($encrypted)
    $file.Write($bytes, 0, $bytes.Length)
    $file.Flush($true)
  } finally { $file.Dispose() }
}
$token = Get-Content -LiteralPath $tokenFile | ConvertTo-SecureString
$credentials = [PSCredential]::new('RPP', $token)
$env:RPP_SNAPSHOT_INGEST_TOKEN = $credentials.GetNetworkCredential().Password
try {
  $result = & node $tsx $cli --manual --send $manifest 2>$null
  if ($LASTEXITCODE -ne 0) {
    [void][Windows.Forms.MessageBox]::Show('Send could not be confirmed. Check rpp_data_status before resending the same manifest.', 'RPP')
    exit 1
  }
  $receipt = $result | ConvertFrom-Json
  $message = if ($receipt.duplicate) { 'Already saved. No new snapshot was created.' } else { 'Snapshot saved.' }
  [void][Windows.Forms.MessageBox]::Show($message, 'RPP')
} finally {
  Remove-Item Env:RPP_SNAPSHOT_INGEST_TOKEN -ErrorAction SilentlyContinue
}
