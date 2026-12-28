param(
    [string] $Revision = 'HEAD'
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
$backupRoot = Split-Path -Parent $repositoryRoot

function Invoke-RepositoryGit {
    & git -C $repositoryRoot @args
    if ($LASTEXITCODE -ne 0) { throw "Git $($args[0]) failed with exit code $LASTEXITCODE." }
}

$commit = (Invoke-RepositoryGit rev-parse --verify --end-of-options "$Revision^{commit}").Trim()
$shortCommit = (Invoke-RepositoryGit rev-parse --short=7 $commit).Trim()
$tag = "backup/$shortCommit"
$tagCommit = & git -C $repositoryRoot rev-parse --verify --quiet "refs/tags/$tag^{commit}"
if ($LASTEXITCODE -eq 1) {
    Invoke-RepositoryGit tag --no-sign $tag $commit
} elseif ($LASTEXITCODE -ne 0 -or $tagCommit -ne $commit) {
    throw "Tag $tag does not resolve to $commit."
}

$bundle = Join-Path $backupRoot "Agents-PC-Team-$shortCommit.bundle"
$run = [Guid]::NewGuid().ToString('N')
$restoreDirectory = Join-Path $repositoryRoot "build/bundle-restore-$shortCommit-$run"
$bundleToVerify = $bundle
if (-not (Test-Path -LiteralPath $bundle)) {
    $bundleToVerify = "$bundle.$run.tmp"
    Invoke-RepositoryGit bundle create $bundleToVerify --all
}

Invoke-RepositoryGit bundle verify $bundleToVerify | Out-Null
Invoke-RepositoryGit clone --quiet --no-checkout $bundleToVerify $restoreDirectory
& git -C $restoreDirectory checkout --quiet --detach $commit
if ($LASTEXITCODE -ne 0) { throw "Could not check out commit $commit from the bundle." }
$restoredCommit = (& git -C $restoreDirectory rev-parse --verify HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $restoredCommit -ne $commit) {
    throw "Restored commit differs from $commit."
}
& git -C $restoreDirectory fsck --full
if ($LASTEXITCODE -ne 0) { throw 'Git integrity check failed in the restored repository.' }

if ($bundleToVerify -ne $bundle) {
    [System.IO.File]::Move($bundleToVerify, $bundle)
    & git -C $restoreDirectory remote set-url origin $bundle
    if ($LASTEXITCODE -ne 0) { throw 'Could not set the restored repository origin to the verified bundle.' }
}
Write-Output "Commit: $commit"
Write-Output "Git bundle: $bundle"
Write-Output "Restored repository: $restoreDirectory"
