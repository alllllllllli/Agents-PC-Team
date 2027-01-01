# Qt Android ARM64 release

This guide covers the earlier Qt Android package. For the native Eta client, see the [Eta build and pairing guide](../apps/client-eta/docs/AGENTS_PC_TEAM.md).

Build the signed Qt APK from a checked-out Git revision using PowerShell 7. Set `AGENTS_PC_TEAM_QT_ROOT` to the Qt 6.12.1 SDK, `AGENTS_PC_TEAM_NINJA` to the Ninja executable, and `ANDROID_NDK_ROOT` to NDK 27.2.12479018. Set `JAVA_HOME` to JDK 21 and `ANDROID_SDK_ROOT` to your Android SDK with Build Tools 35.0.0 or newer. If `GRADLE_USER_HOME` or `ANDROID_USER_HOME` is unset, the script puts that cache under the repository's `build/` directory. Point them to your existing caches on the project drive to reuse downloads.

## Prepare dependencies

- Use the Android ARM64 `libssl_3.so` and `libcrypto_3.so` from the same maintained Qt-compatible OpenSSL build. Pass either the ABI directory itself or its parent. Check the upstream release and build provenance before packaging. OpenSSL 3.5 is a supported LTS branch. The [Qt OpenSSL guide](https://doc.qt.io/qt-6/android-openssl-support.html) documents compilation for Android and the expected library names. [OpenSSL release policy](https://openssl-library.org/policies/releasestrat/)
- The APK includes the project license and the [Qt](../licenses/Qt/NOTICE.md) and [OpenSSL](../licenses/OpenSSL/NOTICE.md) notices under `assets/licenses/`. If redistributing a build using different library sources, update the corresponding source details before packaging.
- Use an existing release signing keystore and key alias. Keep the keystore outside the repository. Use the same key for subsequent updates to the release app.

## Build and verify

```powershell
./tools/package-android.ps1 `
    -CMakeExecutable $cmake `
    -OpenSslRoot 'F:/team-release/openssl-3/ssl_3' `
    -Keystore 'F:/team-release/signing/agents-pc-team.jks' `
    -KeyAlias 'agents-pc-team'
```

Android's signer prompts for the password. For unattended builds, supply `AGENTS_PC_TEAM_ANDROID_STORE_PASSWORD` and, when the key uses a separate password, `AGENTS_PC_TEAM_ANDROID_KEY_PASSWORD` through the process environment. The script exposes these variables only to the signing step and passes their names on the command line. [Android apksigner](https://developer.android.com/tools/apksigner)

The script builds with one worker, aligns the APK before signing, and verifies the manifest, required Qt libraries, 16 KiB alignment of the ARM64 ELF load segments, APK ZIP alignment, and the signature. It saves the signed APK under `build/android-packages/` and prints its path and SHA-256 hash. The release app ID is `team.agentspc.client`, so an existing Debug build can stay installed. The release app has its own pairing and local session index. [Android page-size guidance](https://developer.android.com/guide/practices/page-sizes)

For a read-only artifact check, use the same SDK and JDK paths:

```powershell
./tools/package-android.ps1 -VerifyApk 'F:/team-release/Agents-PC-Team-android-arm64.apk'
```

On the target device, install the signed APK and follow the [acceptance guide](acceptance.md) using the service HTTPS address. Verify pairing, close and relaunch, and confirm that the existing device identity sends a fresh heartbeat. Record the Git revision, APK hash, signing certificate fingerprint, OpenSSL build reference, and physical device used.
