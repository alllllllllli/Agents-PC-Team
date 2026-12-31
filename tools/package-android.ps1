#Requires -Version 7.0
[CmdletBinding(DefaultParameterSetName = 'Package')]
param(
    [Parameter(ParameterSetName = 'Package')]
    [string] $CMakeExecutable = 'cmake',
    [Parameter(ParameterSetName = 'Package', Mandatory)]
    [string] $OpenSslRoot,
    [Parameter(ParameterSetName = 'Package', Mandatory)]
    [string] $Keystore,
    [Parameter(ParameterSetName = 'Package', Mandatory)]
    [string] $KeyAlias,
    [Parameter(ParameterSetName = 'Verify', Mandatory)]
    [string] $VerifyApk,
    [string] $SdkRoot = $env:ANDROID_SDK_ROOT,
    [string] $JavaHome = $env:JAVA_HOME
)

$ErrorActionPreference = 'Stop'
$repositoryRoot = Split-Path -Parent $PSScriptRoot
if (-not $SdkRoot -or -not $JavaHome) {
    throw 'Set ANDROID_SDK_ROOT and JAVA_HOME, or pass -SdkRoot and -JavaHome.'
}
$SdkRoot = (Resolve-Path -LiteralPath $SdkRoot).Path
$java = Join-Path (Resolve-Path -LiteralPath $JavaHome).Path 'bin/java.exe'
if (-not (Test-Path -LiteralPath $java -PathType Leaf)) {
    throw 'The selected JDK does not contain bin/java.exe.'
}
$buildTools = Get-ChildItem -LiteralPath (Join-Path $SdkRoot 'build-tools') -Directory |
    Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' -and [version]$_.Name -ge [version]'35.0.0' } |
    Sort-Object { [version]$_.Name } -Descending |
    Select-Object -First 1
if (-not $buildTools) {
    throw 'Install Android SDK Build Tools 35.0.0 or newer.'
}
$signerJar = Join-Path $buildTools.FullName 'lib/apksigner.jar'
$zipalign = Join-Path $buildTools.FullName 'zipalign.exe'
$aapt = Join-Path $buildTools.FullName 'aapt2.exe'
foreach ($tool in @($signerJar, $zipalign, $aapt)) {
    if (-not (Test-Path -LiteralPath $tool -PathType Leaf)) {
        throw "Android SDK Build Tools is missing $tool."
    }
}

function Assert-Arm64LoadAlignment([System.IO.Compression.ZipArchiveEntry] $Entry) {
    $pageSize = 16KB
    $elfHeaderSize = 64
    $programHeaderSize = 56
    $reader = [System.IO.BinaryReader]::new($Entry.Open())
    try {
        # ELF64, little-endian, current version, shared object, AArch64.
        if ($Entry.Length -lt $elfHeaderSize -or $reader.ReadUInt32() -ne 0x464C457F -or
            $reader.ReadByte() -ne 2 -or $reader.ReadByte() -ne 1 -or $reader.ReadByte() -ne 1) {
            throw "Expected a little-endian ELF64 library at $($Entry.FullName)."
        }
        $null = $reader.ReadBytes(9)
        if ($reader.ReadUInt16() -ne 3 -or $reader.ReadUInt16() -ne 183 -or $reader.ReadUInt32() -ne 1) {
            throw "Expected an AArch64 ELF shared library at $($Entry.FullName)."
        }
        $null = $reader.ReadUInt64() # e_entry
        $programHeaderOffset = $reader.ReadUInt64()
        $null = $reader.ReadBytes(12) # e_shoff, e_flags
        $headerSize = $reader.ReadUInt16()
        $entrySize = $reader.ReadUInt16()
        $entryCount = $reader.ReadUInt16()
        $null = $reader.ReadBytes(6) # Remaining section header metadata

        $tableSize = $entryCount * $programHeaderSize
        if ($headerSize -ne $elfHeaderSize -or $entrySize -ne $programHeaderSize -or $entryCount -eq 0 -or
            $programHeaderOffset -lt $elfHeaderSize -or $tableSize -gt $Entry.Length -or
            $programHeaderOffset -gt ($Entry.Length - $tableSize)) {
            throw "Invalid ELF program header table in $($Entry.FullName)."
        }

        # APK entry streams may be compressed and forward only.
        $remaining = [long]$programHeaderOffset - $elfHeaderSize
        while ($remaining -gt 0) {
            $skip = [Math]::Min($remaining, 4096)
            if ($reader.ReadBytes($skip).Length -ne $skip) {
                throw "Truncated ELF header in $($Entry.FullName)."
            }
            $remaining -= $skip
        }

        $hasLoadSegment = $false
        for ($index = 0; $index -lt $entryCount; $index++) {
            $type = $reader.ReadUInt32()
            if ($type -ne 1) { # PT_LOAD
                $trailingSize = $programHeaderSize - 4
                if ($reader.ReadBytes($trailingSize).Length -ne $trailingSize) {
                    throw "Truncated ELF program header in $($Entry.FullName)."
                }
                continue
            }
            $hasLoadSegment = $true
            $null = $reader.ReadUInt32() # p_flags
            $fileOffset = $reader.ReadUInt64()
            $virtualAddress = $reader.ReadUInt64()
            $null = $reader.ReadBytes(24) # p_paddr, p_filesz, p_memsz
            $alignment = $reader.ReadUInt64()
            if ($alignment -lt $pageSize -or ($alignment -band ($alignment - 1)) -ne 0 -or
                ($fileOffset % $alignment) -ne ($virtualAddress % $alignment)) {
                throw "ELF LOAD segment $index in $($Entry.FullName) is not 16 KiB aligned."
            }
        }
        if (-not $hasLoadSegment) {
            throw "No ELF LOAD segments found in $($Entry.FullName)."
        }
    } finally {
        $reader.Dispose()
    }
}

function Assert-ReleaseApk([string] $Path, [switch] $Signed, [switch] $WithNotices) {
    $app = & $aapt dump badging $Path
    if ($LASTEXITCODE -ne 0) { throw 'Could not read the Android APK manifest.' }
    if (-not ($app -match "^package: name='team\.agentspc\.client'") -or
        ($app -match '^application-debuggable')) {
        throw 'Expected a non-debuggable APK with package name team.agentspc.client.'
    }
    if (-not ($app -match "^native-code: 'arm64-v8a'\s*$")) {
        throw 'Expected an APK for the arm64-v8a ABI only.'
    }

    $archive = [System.IO.Compression.ZipFile]::OpenRead($Path)
    try {
        if ($WithNotices) {
            $notices = @(
                'Agents-PC-Team/LICENSE',
                'Qt/LGPL-3.0-only.txt',
                'Qt/GPL-3.0-only.txt',
                'Qt/NOTICE.md',
                'OpenSSL/LICENSE.txt',
                'OpenSSL/NOTICE.md'
            )
            foreach ($notice in $notices) {
                $entry = $archive.GetEntry("assets/licenses/$notice")
                if (-not $entry -or -not $entry.Length) {
                    throw "Android APK is missing the license or notice $notice."
                }
            }
        }
        $required = @(
            'libagents_pc_team_client_arm64-v8a.so',
            'libc++_shared.so',
            'libQt6Concurrent_arm64-v8a.so',
            'libQt6Core_arm64-v8a.so',
            'libQt6Gui_arm64-v8a.so',
            'libQt6Network_arm64-v8a.so',
            'libQt6Sql_arm64-v8a.so',
            'libQt6Widgets_arm64-v8a.so',
            'libplugins_platforms_qtforandroid_arm64-v8a.so',
            'libplugins_sqldrivers_qsqlite_arm64-v8a.so',
            'libplugins_tls_qopensslbackend_arm64-v8a.so',
            'libcrypto_3.so',
            'libssl_3.so'
        )
        foreach ($library in $required) {
            $entry = $archive.GetEntry("lib/arm64-v8a/$library")
            if (-not $entry -or -not $entry.Length) {
                throw "Android APK is missing the ARM64 library $library."
            }
        }
        foreach ($entry in $archive.Entries) {
            if ($entry.FullName -cmatch '^lib/arm64-v8a/[^/]+\.so$') {
                Assert-Arm64LoadAlignment -Entry $entry
            }
        }
    } finally {
        $archive.Dispose()
    }

    if ($Signed) {
        & $zipalign -c -P 16 4 $Path
        if ($LASTEXITCODE -ne 0) { throw 'Android APK ZIP alignment check failed.' }
        & $java -jar $signerJar verify --verbose --print-certs $Path
        if ($LASTEXITCODE -ne 0) { throw 'Android APK signature verification failed.' }
    }
}

if ($PSCmdlet.ParameterSetName -eq 'Verify') {
    $apk = (Resolve-Path -LiteralPath $VerifyApk).Path
    Assert-ReleaseApk -Path $apk -Signed
    Get-FileHash -Algorithm SHA256 -LiteralPath $apk
    return
}

$cmake = (Get-Command $CMakeExecutable -CommandType Application).Source
$OpenSslRoot = (Resolve-Path -LiteralPath $OpenSslRoot).Path
$Keystore = (Resolve-Path -LiteralPath $Keystore).Path
if (-not (Test-Path -LiteralPath $Keystore -PathType Leaf)) {
    throw 'Pass the path to an existing Android release keystore.'
}

$previousEnvironment = @{}
$packageEnvironment = @{
    ANDROID_SDK_ROOT = $SdkRoot
    JAVA_HOME = (Resolve-Path -LiteralPath $JavaHome).Path
    TEMP = Join-Path $repositoryRoot 'build/android-arm64-release/temp'
    TMP = Join-Path $repositoryRoot 'build/android-arm64-release/temp'
    TMPDIR = Join-Path $repositoryRoot 'build/android-arm64-release/temp'
    GRADLE_OPTS = "$env:GRADLE_OPTS -Dorg.gradle.daemon=false -Dorg.gradle.workers.max=1"
}
if (-not $env:GRADLE_USER_HOME) {
    $packageEnvironment.GRADLE_USER_HOME = Join-Path $repositoryRoot 'build/android-gradle-home'
}
if (-not $env:ANDROID_USER_HOME) {
    $packageEnvironment.ANDROID_USER_HOME = Join-Path $repositoryRoot 'build/android-user-home'
}
New-Item -ItemType Directory -Path $packageEnvironment.TEMP -Force | Out-Null
$passwordOptions = @{
    AGENTS_PC_TEAM_ANDROID_STORE_PASSWORD = '--ks-pass'
    AGENTS_PC_TEAM_ANDROID_KEY_PASSWORD = '--key-pass'
}

Push-Location -LiteralPath $repositoryRoot
try {
    foreach ($name in $packageEnvironment.Keys) {
        $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $packageEnvironment[$name])
    }
    foreach ($name in $passwordOptions.Keys) {
        $previousEnvironment[$name] = [Environment]::GetEnvironmentVariable($name)
        [Environment]::SetEnvironmentVariable($name, $null)
    }
    & $cmake --preset android-arm64-release "-DOPENSSL_ROOT_DIR=$OpenSslRoot"
    if ($LASTEXITCODE -ne 0) { throw 'Android Release configuration failed.' }
    & $cmake --build --preset android-arm64-release --parallel 1
    if ($LASTEXITCODE -ne 0) { throw 'Android Release build failed.' }

    $unsigned = Join-Path $repositoryRoot 'build/android-arm64-release/apps/client/android-build/agents_pc_team_client.apk'
    Assert-ReleaseApk -Path $unsigned -WithNotices

    $packageRun = Join-Path $repositoryRoot ('build/android-packages/' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $packageRun -Force | Out-Null
    $aligned = Join-Path $packageRun 'aligned-unsigned.apk'
    $unverified = Join-Path $packageRun 'unverified.apk'
    $release = Join-Path $packageRun 'Agents-PC-Team-android-arm64.apk'
    try {
        & $zipalign -P 16 4 $unsigned $aligned
        if ($LASTEXITCODE -ne 0) { throw 'Android APK ZIP alignment failed.' }

        $arguments = @('sign', '--ks', $Keystore, '--ks-key-alias', $KeyAlias, '--out', $unverified)
        try {
            foreach ($name in $passwordOptions.Keys) {
                if ($previousEnvironment[$name]) {
                    [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name])
                    $arguments += @($passwordOptions[$name], "env:$name")
                }
            }
            & $java -jar $signerJar @arguments $aligned
            if ($LASTEXITCODE -ne 0) { throw 'Android APK signing failed.' }
        } finally {
            foreach ($name in $passwordOptions.Keys) {
                [Environment]::SetEnvironmentVariable($name, $null)
            }
        }

        Assert-ReleaseApk -Path $unverified -Signed -WithNotices
        Move-Item -LiteralPath $unverified -Destination $release
        Get-FileHash -Algorithm SHA256 -LiteralPath $release
    } finally {
        Remove-Item -LiteralPath $aligned, $unverified, "$unverified.idsig" -ErrorAction SilentlyContinue
    }
} finally {
    foreach ($name in $previousEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $previousEnvironment[$name])
    }
    Pop-Location
}
