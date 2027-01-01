# Agents-PC Team for Android

This variant is based on [Eta v4.0.5](https://github.com/Mangi-11/Eta/tree/v4.0.5) (`4142c5f`). Mangi-11 and the Eta contributors wrote the original app. The [GPL-3.0 license](LICENSE) applies to this Android app, including the Agents-PC Team changes. Eta's original guides are available in [Chinese](README.md) and [English](README_EN.md).

Open **Settings → Agents-PC Team** to pair with the coordination service, view the roster and assigned tasks, send requests in captain or swarm mode, and sync session indexes. The Team screens use Eta's Jetpack Compose components, Miuix theme, and navigation. Pairing credentials are stored with Android Keystore protection, and release builds require HTTPS.

From `apps/client-eta`, use Eta's Gradle wrapper and Android toolchain to build a debug APK:

```powershell
.\gradlew.bat :app:assembleDebug --max-workers=2
```

The APK targets ARM64 devices running Android 14 or newer. A debug build may connect to an isolated service over Android emulator loopback. Use Eta's upstream build instructions for additional signing and toolchain details.
