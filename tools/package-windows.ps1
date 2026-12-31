param(
    [string] $CMakeExecutable = 'cmake',
    [string] $QtRoot = $env:AGENTS_PC_TEAM_QT_ROOT
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$cmake = (Get-Command $CMakeExecutable -CommandType Application).Source

if (-not $QtRoot -or -not (Test-Path -LiteralPath (Join-Path $QtRoot 'msvc2022_64/lib/cmake/Qt6/Qt6Config.cmake'))) {
    throw 'Set AGENTS_PC_TEAM_QT_ROOT or pass -QtRoot with the path to Qt 6.12 containing msvc2022_64.'
}

$previousQtRoot = $env:AGENTS_PC_TEAM_QT_ROOT
Push-Location -LiteralPath $repositoryRoot
try {
    $env:AGENTS_PC_TEAM_QT_ROOT = (Resolve-Path -LiteralPath $QtRoot).Path

    & $cmake --preset windows-release
    if ($LASTEXITCODE -ne 0) { throw "Release configure failed with exit code $LASTEXITCODE." }

    & $cmake --build --preset windows-release
    if ($LASTEXITCODE -ne 0) { throw "Release build failed with exit code $LASTEXITCODE." }

    $packageName = 'Agents-PC-Team-windows-x64'
    $packageRun = Join-Path $repositoryRoot ('build/windows-packages/' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff'))
    $packageDirectory = Join-Path $packageRun $packageName
    $archive = Join-Path $packageRun "$packageName.zip"
    New-Item -ItemType Directory -Path $packageDirectory | Out-Null

    & $cmake --install 'build/windows-release' --config Release --prefix $packageDirectory
    if ($LASTEXITCODE -ne 0) { throw "Release install failed with exit code $LASTEXITCODE." }

    $requiredFiles = @(
        'LICENSE',
        'licenses/Qt/LGPL-3.0-only.txt',
        'licenses/Qt/GPL-3.0-only.txt',
        'licenses/Qt/NOTICE.md',
        'licenses/WebView2/LICENSE.txt',
        'licenses/WebView2/NOTICE.txt',
        'bin/agents_pc_team_client.exe',
        'bin/Qt6Gui.dll',
        'bin/Qt6Network.dll',
        'bin/Qt6Sql.dll',
        'bin/msvcp140.dll',
        'bin/vcruntime140.dll',
        'plugins/platforms/qwindows.dll',
        'plugins/sqldrivers/qsqlite.dll',
        'plugins/tls/qschannelbackend.dll'
    )
    foreach ($relativePath in $requiredFiles) {
        if (-not (Test-Path -LiteralPath (Join-Path $packageDirectory $relativePath) -PathType Leaf)) {
            throw "Release install is missing $relativePath."
        }
    }

    Compress-Archive -LiteralPath $packageDirectory -DestinationPath $archive
    Write-Output "Windows Release executable: $(Join-Path $packageDirectory 'bin/agents_pc_team_client.exe')"
    Write-Output "Windows Release archive: $archive"
} finally {
    $env:AGENTS_PC_TEAM_QT_ROOT = $previousQtRoot
    Pop-Location
}
