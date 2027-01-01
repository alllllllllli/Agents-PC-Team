# Agents-PC Team on Eta

The Android client builds on [Eta v4.0.5](https://github.com/Mangi-11/Eta/tree/4142c5fac549576a144810f4f45bdbf3cefe950a) by Mangi-11 and the Eta contributors. The Team workspace uses Eta's Kotlin, Jetpack Compose, and Miuix components, appearance settings, and navigation. The Android source carries Eta's [GPL-3.0 license](../LICENSE).

## Pair and use the team

1. Start the coordination service and connect the Windows client as owner. Follow the [quick start](../../../docs/quick-start.md).
2. In Windows, create a new device pairing code. In Eta, open **Settings → Agents-PC Team** and enter the HTTPS coordination address, a device name, and that code.
3. Open **Customer chat** to send a request in captain or swarm mode. Tap a request to see its status, respond to a follow-up question, or read the team's final reply.
4. Open **Team and devices** for the roster, or **Assigned tasks** for this device's tasks.
5. Open **Session index** to see account-wide indexes. Select **Sync Eta session index** to publish Eta session IDs and timestamps. Titles and conversation contents stay on the phone.

Use trusted HTTPS for connections between physical devices. The debug APK also allows HTTP on loopback and the Android Emulator host address `10.0.2.2`. Eta keeps the paired device credential in local storage encrypted with Android Keystore.

With a configured HTTPS hostname, Eta can use a local address advertised by coordination. The address must be on an active local subnet, present a trusted certificate for the configured hostname, and report the same coordination instance. Eta returns to the saved address if the local route drops. See [device connectivity](../../../docs/connectivity.md#prefer-the-local-network) for the service settings.

## Build a debug APK

Set `JAVA_HOME` to a JDK 25 installation and `ANDROID_HOME` to an Android SDK with Platform 37.2, Build Tools 37.0.0, and NDK 30.0.16248370. To keep the SDK and Gradle cache on the project drive, set `ANDROID_HOME`, `ANDROID_USER_HOME`, and `GRADLE_USER_HOME` to directories on that drive.

From `apps/client-eta`, run the Gradle wrapper.

```powershell
.\gradlew.bat :app:assembleDebug --max-workers=2
```

On Linux, run `./gradlew :app:assembleDebug --max-workers=2`. The APK appears under `app/build/outputs/apk/debug/`.

The Debug preview targets Android 12 (API 31) or later and installs under `io.github.mangi.eta.debug`. Release builds require Android 14 (API 34) or later. Both variants include `arm64-v8a` native libraries. An x86-64 emulator needs an Android image with ARM64 translation.

Before promoting the Debug preview, run the [physical-device acceptance checks](../../../docs/acceptance.md) on Android 12 and verify Eta's terminal. Root, virtual displays, and LSPosed also need Android 12 device validation.
