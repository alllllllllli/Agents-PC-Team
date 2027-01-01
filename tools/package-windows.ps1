param(
    [string] $CMakeExecutable = 'cmake',
    [string] $QtRoot = $env:AGENTS_PC_TEAM_QT_ROOT,
    [switch] $IncludeCoordinationPreview,
    [string] $CargoExecutable = 'cargo',
    [switch] $CargoOffline
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$cmake = (Get-Command $CMakeExecutable -CommandType Application).Source

if (-not $QtRoot -or -not (Test-Path -LiteralPath (Join-Path $QtRoot 'msvc2022_64/lib/cmake/Qt6/Qt6Config.cmake'))) {
    throw 'Set AGENTS_PC_TEAM_QT_ROOT or pass -QtRoot with the path to Qt 6.12 containing msvc2022_64.'
}

function Install-CoordinationPreview([string] $destination) {
    $cargo = (Get-Command $CargoExecutable -CommandType Application).Source
    $manifest = Join-Path $repositoryRoot 'services/coordination-rust/Cargo.toml'
    $targetDirectory = Join-Path $repositoryRoot 'build/coordination-rust'
    $target = 'x86_64-pc-windows-msvc'
    $dependencyFlags = @('--locked')
    if ($CargoOffline) { $dependencyFlags += '--offline' }

    & $cargo build @dependencyFlags --release --jobs 2 --target-dir $targetDirectory --manifest-path $manifest
    if ($LASTEXITCODE -ne 0) { throw "Rust Release build failed with exit code $LASTEXITCODE." }

    $metadataJson = & $cargo metadata @dependencyFlags --format-version 1 --filter-platform $target --manifest-path $manifest
    if ($LASTEXITCODE -ne 0) { throw "Reading Rust dependencies failed with exit code $LASTEXITCODE." }
    $metadata = $metadataJson | ConvertFrom-Json
    $noticesRoot = Join-Path $destination 'licenses/coordination-rust'
    New-Item -ItemType Directory -Path $noticesRoot | Out-Null
    $index = foreach ($dependency in $metadata.packages | Where-Object { $_.source } | Sort-Object -Property name, version) {
        $folderName = "$($dependency.name)-$($dependency.version)"
        $crateRoot = Split-Path -Parent $dependency.manifest_path
        $notices = @(Get-ChildItem -LiteralPath $crateRoot -File | Where-Object { $_.Name -match '^(LICENSE|COPYING|NOTICE|COPYRIGHT)' })
        if ($dependency.license_file) {
            $notices += Get-Item -LiteralPath (Join-Path $crateRoot $dependency.license_file)
        }
        if ($notices.Count -eq 0) { throw "No license notice found for Rust dependency $folderName." }
        $crateNotices = New-Item -ItemType Directory -Path (Join-Path $noticesRoot $folderName)
        foreach ($notice in ($notices | Sort-Object -Property FullName -Unique)) {
            $noticePath = Join-Path $crateNotices.FullName $notice.Name
            [IO.File]::WriteAllBytes($noticePath, [IO.File]::ReadAllBytes($notice.FullName))
        }
        "$folderName ($($dependency.license))"
    }
    @('Rust coordination dependencies for Windows x64', '', 'The service also bundles the public-domain SQLite amalgamation.', '', $index) |
        Set-Content -LiteralPath (Join-Path $noticesRoot 'NOTICE.txt') -Encoding UTF8

    Copy-Item -LiteralPath (Join-Path $targetDirectory 'release/agents-pc-team-coordination.exe') -Destination (Join-Path $destination 'bin')
    Copy-Item -LiteralPath (Join-Path $repositoryRoot 'start-coordination-preview.cmd') -Destination $destination
    $launcherDirectory = New-Item -ItemType Directory -Path (Join-Path $destination 'tools')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'start-coordination.ps1') -Destination $launcherDirectory.FullName
}

$previousQtRoot = $env:AGENTS_PC_TEAM_QT_ROOT
Push-Location -LiteralPath $repositoryRoot
try {
    $env:AGENTS_PC_TEAM_QT_ROOT = (Resolve-Path -LiteralPath $QtRoot).Path

    & $cmake --preset windows-release
    if ($LASTEXITCODE -ne 0) { throw "Release configure failed with exit code $LASTEXITCODE." }

    & $cmake --build --preset windows-release --parallel 2
    if ($LASTEXITCODE -ne 0) { throw "Release build failed with exit code $LASTEXITCODE." }

    $packageName = 'Agents-PC-Team-windows-x64'
    if ($IncludeCoordinationPreview) { $packageName += '-coordination-preview' }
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

    if ($IncludeCoordinationPreview) {
        Install-CoordinationPreview $packageDirectory
    }

    Compress-Archive -LiteralPath $packageDirectory -DestinationPath $archive
    Write-Output "Windows Release executable: $(Join-Path $packageDirectory 'bin/agents_pc_team_client.exe')"
    Write-Output "Windows Release archive: $archive"
} finally {
    $env:AGENTS_PC_TEAM_QT_ROOT = $previousQtRoot
    Pop-Location
}
