# Windows-only test-gate supervisor. The gate supplies one ASCII budget line and
# one base64 UTF-8 command line over stdin, then holds stdin open until cancellation.
$ErrorActionPreference = 'Stop'
try {
  $budget = [UInt64]::Parse([Console]::ReadLine(), [Globalization.CultureInfo]::InvariantCulture)
  $line = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String([Console]::ReadLine()))
  Add-Type -Path (Join-Path $PSScriptRoot 'gate-overlap-job.cs')
  exit [XteaGateJob]::Run($line, $budget)
} catch {
  [Console]::Error.WriteLine('OVERLAP supervisor failed: ' + $_.Exception.Message)
  exit 1
}
