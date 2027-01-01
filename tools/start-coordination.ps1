param(
    [switch] $RustPreview
)

$ErrorActionPreference = 'Stop'

$repositoryRoot = Split-Path -Parent $PSScriptRoot
$serviceArguments = @()
if ($RustPreview) {
    $packagedService = Join-Path $repositoryRoot 'bin/agents-pc-team-coordination.exe'
    $builtService = Join-Path $repositoryRoot 'build/coordination-rust/release/agents-pc-team-coordination.exe'
    $service = if (Test-Path -LiteralPath $packagedService -PathType Leaf) { $packagedService } else { $builtService }
    if (-not (Test-Path -LiteralPath $service -PathType Leaf)) {
        throw 'The Rust coordination executable is missing. Extract the complete Windows preview ZIP or build the Rust Release executable.'
    }
    if (-not $env:AGENTS_PC_TEAM_DATA_DIR) {
        $env:AGENTS_PC_TEAM_DATA_DIR = if ([IO.Path]::GetPathRoot($repositoryRoot) -eq 'F:\') {
            'F:\Agents-PC-Team-rust-preview'
        } else {
            Join-Path $env:LOCALAPPDATA 'Agents-PC-Team-rust-preview'
        }
    }
    if (-not $env:AGENTS_PC_TEAM_PORT) { $env:AGENTS_PC_TEAM_PORT = '13091' }
} else {
    $node = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if (-not $node) {
        throw 'Node.js 22.5 or newer is required. Install it and reopen the launcher.'
    }
    $service = $node.Source
    $serviceArguments = @(Join-Path $repositoryRoot 'services/coordination/src/agents_pc_team_service.js')

    if (-not $env:AGENTS_PC_TEAM_DATA_DIR -and [IO.Path]::GetPathRoot($repositoryRoot) -eq 'F:\') {
        $env:AGENTS_PC_TEAM_DATA_DIR = 'F:\Agents-PC-Team-data'
    }
}

$tokenBytes = New-Object byte[] 32
$random = [Security.Cryptography.RandomNumberGenerator]::Create()
try {
    $random.GetBytes($tokenBytes)
    $env:AGENTS_PC_TEAM_BOARD_TOKEN = [Convert]::ToBase64String($tokenBytes)
} finally {
    $random.Dispose()
}

Write-Host "Owner token for this run: $env:AGENTS_PC_TEAM_BOARD_TOKEN"
& $service @serviceArguments
exit $LASTEXITCODE
