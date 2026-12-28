param(
    [ValidateSet('Debug', 'Release')]
    [string] $Configuration = 'Debug',
    [string] $BuildDirectory = 'build/core'
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$resolvedBuildDirectory = Join-Path $repositoryRoot $BuildDirectory
$cmakeCommand = Get-Command cmake -ErrorAction SilentlyContinue
$cmakeExecutable = if ($cmakeCommand) {
    $cmakeCommand.Source
} else {
    'F:\tools\VS2022BuildTools\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin\cmake.exe'
}

if (-not (Test-Path -LiteralPath $cmakeExecutable)) {
    throw "CMake was not found at $cmakeExecutable"
}

& $cmakeExecutable -S $repositoryRoot -B $resolvedBuildDirectory -A x64
if ($LASTEXITCODE -ne 0) {
    throw "CMake configure failed with exit code $LASTEXITCODE"
}

& $cmakeExecutable --build $resolvedBuildDirectory --config $Configuration
if ($LASTEXITCODE -ne 0) {
    throw "CMake build failed with exit code $LASTEXITCODE"
}

$ctestExecutable = Join-Path (Split-Path -Parent $cmakeExecutable) 'ctest.exe'
if (-not (Test-Path -LiteralPath $ctestExecutable)) {
    throw "CTest was not found beside CMake at $ctestExecutable"
}

& $ctestExecutable --test-dir $resolvedBuildDirectory -C $Configuration --output-on-failure
if ($LASTEXITCODE -ne 0) {
    throw "Core tests failed with exit code $LASTEXITCODE"
}
