# Launch the same Node CLI from a regular terminal or a minimal Windows agent shell.
$winDir = [Environment]::GetFolderPath('Windows')
$localDataDir = [Environment]::GetFolderPath('LocalApplicationData')
$defaults = @{
    SystemRoot = $winDir
    windir = $winDir
    SystemDrive = [IO.Path]::GetPathRoot($winDir).TrimEnd('\')
    LOCALAPPDATA = $localDataDir
    APPDATA = [Environment]::GetFolderPath('ApplicationData')
    USERPROFILE = [Environment]::GetFolderPath('UserProfile')
}
$added = @()
try {
    foreach ($name in $defaults.Keys) {
        if (-not [Environment]::GetEnvironmentVariable($name, 'Process')) {
            [Environment]::SetEnvironmentVariable($name, $defaults[$name], 'Process')
            $added += $name
        }
    }
    $nodePath = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
    if (-not $nodePath) {
        $nodePath = Join-Path $localDataDir 'mise\installs\node\24.19.0\node.exe'
        if (-not (Test-Path -LiteralPath $nodePath)) { throw 'Node.js 24.19 or later is required on PATH.' }
    }
    $entry = Join-Path $PSScriptRoot 'devin-free.mjs'
    $OutputEncoding = [Text.UTF8Encoding]::new($false)
    if ($MyInvocation.ExpectingInput) { $input | & $nodePath $entry @args }
    else { & $nodePath $entry @args }
    $workerExit = $LASTEXITCODE
} finally {
    foreach ($name in $added) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
}
exit $workerExit
