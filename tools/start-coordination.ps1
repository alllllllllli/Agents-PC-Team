[CmdletBinding(DefaultParameterSetName = 'Bun')]
param(
    [Parameter(ParameterSetName = 'Node')]
    [switch] $Node,

    [Parameter(ParameterSetName = 'RustPreview')]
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
    $entryPoint = Join-Path $repositoryRoot 'services/coordination/src/agents_pc_team_service.js'
    if ($Node) {
        $runtime = Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $runtime) {
            throw 'The -Node option requires Node.js 22.5 or newer on PATH.'
        }
        $serviceArguments = @($entryPoint)
    } else {
        $runtime = Get-Command bun.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
        if (-not $runtime) {
            throw 'Install Bun 1.5.0 or newer, add it to PATH, and reopen the launcher. Use -Node to start with Node.js.'
        }
        $version = & $runtime.Source --version
        $bunVersion = $null
        if ($LASTEXITCODE -ne 0 -or -not [version]::TryParse($version, [ref] $bunVersion) -or $bunVersion -lt [version] '1.5.0') {
            throw "Bun 1.5.0 or newer is required. Found '$version'. Use -Node to start with Node.js."
        }
        $serviceArguments = @('--no-env-file', '--no-install', $entryPoint)
    }
    $service = $runtime.Source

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
