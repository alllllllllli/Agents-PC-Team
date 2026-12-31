# Qt

Thank you to The Qt Company and the Qt contributors. Agents-PC Team dynamically links to Qt on Windows and Android. The redistributed Qt libraries are covered by the GNU Lesser General Public License version 3. The LGPL and the GPL text it incorporates accompany this notice.

The reference builds use the unmodified Qt 6.12.1 SDK. The corresponding sources are in the [official Qt 6.12.1 submodule archives](https://download.qt.io/archive/qt/6.12/6.12.1/submodules/), including `qtbase` and `qtsvg`. Qt also publishes the [Qt Base](https://github.com/qt/qtbase/tree/v6.12.1) and [Qt SVG](https://github.com/qt/qtsvg/tree/v6.12.1) source trees. The Qt SDK's SPDX files identify the source revision, copyright and licensing information for individual Qt components and their third-party dependencies.

You may modify and replace the Qt libraries and reverse engineer the application to debug those modifications as permitted by the LGPL. On Windows, compatible replacement DLLs and plugins can be installed beside the executable. On Android, use the Agents-PC Team source and the documented Android build steps to build and sign an APK using your modified, compatible Qt SDK.
