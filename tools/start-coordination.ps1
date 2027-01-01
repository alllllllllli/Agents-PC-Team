$ErrorActionPreference = 'Stop'

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $node) {
    throw 'Node.js 22.5 or newer is required. Install it and reopen the launcher.'
}

if (-not $env:AGENTS_PC_TEAM_DATA_DIR -and [IO.Path]::GetPathRoot($repositoryRoot) -eq 'F:\') {
    $env:AGENTS_PC_TEAM_DATA_DIR = 'F:\Agents-PC-Team-data'
}

if (-not $env:AGENTS_PC_TEAM_BOARD_TOKEN) {
    $ownerToken = Read-Host 'Enter the owner token (at least 32 bytes)' -AsSecureString
    $tokenBuffer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($ownerToken)
    try {
        $env:AGENTS_PC_TEAM_BOARD_TOKEN = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($tokenBuffer)
    } finally {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($tokenBuffer)
        $ownerToken.Dispose()
    }
}

$service = Join-Path $repositoryRoot 'services\coordination\src\agents_pc_team_service.js'
& $node.Source $service
exit $LASTEXITCODE
