find_package(Qt6 6.12 REQUIRED COMPONENTS Widgets Network Sql Concurrent)

qt_add_executable(agents_pc_team_client
    src/main.cpp
    src/coordination_network.cpp
    src/coordination_network.hpp
    src/customer_page.cpp
    src/customer_page.hpp
    src/device_credentials.cpp
    src/device_credentials.hpp
    src/html_host.cpp
    src/html_host.hpp
    src/local_sessions.cpp
    src/local_sessions.hpp
    src/session_index_sync.cpp
    src/session_index_sync.hpp
    src/session_list.cpp
    src/session_list.hpp
    src/web_window.cpp
    src/web_window.hpp
)

qt_add_resources(agents_pc_team_client html_ui
    PREFIX "/html"
    BASE web
    FILES web/index.html web/styles.css web/app.js
)
qt_add_resources(agents_pc_team_client branding
    PREFIX "/branding"
    BASE assets
    FILES assets/app-icon.png
)
set_target_properties(agents_pc_team_client PROPERTIES AUTOMOC ON)

target_compile_features(agents_pc_team_client PRIVATE cxx_std_20)
target_link_libraries(agents_pc_team_client PRIVATE
    Qt6::Widgets
    Qt6::Network
    Qt6::Sql
    Qt6::Concurrent
    agents_pc_team_contracts
    agents_pc_team_core
)

if(ANDROID)
    set(android_openssl_root "${OPENSSL_ROOT_DIR}")
    cmake_path(ABSOLUTE_PATH android_openssl_root BASE_DIRECTORY "${CMAKE_SOURCE_DIR}" NORMALIZE)
    set(android_openssl_dir "${android_openssl_root}/${CMAKE_ANDROID_ARCH_ABI}")
    if(NOT EXISTS "${android_openssl_dir}/libcrypto_3.so")
        set(android_openssl_dir "${android_openssl_root}")
    endif()
    if(NOT OPENSSL_ROOT_DIR OR
        NOT EXISTS "${android_openssl_dir}/libcrypto_3.so" OR
        NOT EXISTS "${android_openssl_dir}/libssl_3.so")
        message(FATAL_ERROR
            "Set OPENSSL_ROOT_DIR to the Android OpenSSL 3 library directory for "
            "${CMAKE_ANDROID_ARCH_ABI}. Both libcrypto_3.so and libssl_3.so are required for HTTPS.")
    endif()
    set(android_package_source "${CMAKE_CURRENT_BINARY_DIR}/android-package-source")
    file(GLOB_RECURSE android_package_files CONFIGURE_DEPENDS
        RELATIVE "${CMAKE_CURRENT_SOURCE_DIR}/android" "android/*")
    foreach(file IN LISTS android_package_files)
        configure_file("android/${file}" "${android_package_source}/${file}" COPYONLY)
    endforeach()
    configure_file(assets/app-icon.png
        "${android_package_source}/res/mipmap-nodpi/ic_launcher.png" COPYONLY)
    configure_file("${PROJECT_SOURCE_DIR}/LICENSE"
        "${android_package_source}/assets/licenses/Agents-PC-Team/LICENSE" COPYONLY)
    foreach(file IN ITEMS LGPL-3.0-only.txt GPL-3.0-only.txt NOTICE.md)
        configure_file("${PROJECT_SOURCE_DIR}/licenses/Qt/${file}"
            "${android_package_source}/assets/licenses/Qt/${file}" COPYONLY)
    endforeach()
    foreach(file IN ITEMS LICENSE.txt NOTICE.md)
        configure_file("${PROJECT_SOURCE_DIR}/licenses/OpenSSL/${file}"
            "${android_package_source}/assets/licenses/OpenSSL/${file}" COPYONLY)
    endforeach()
    set(qt_android_sbom "${Qt6_DIR}/../../../sbom/qtbase-${Qt6_VERSION}.spdx")
    if(EXISTS "${qt_android_sbom}")
        configure_file("${qt_android_sbom}"
            "${android_package_source}/assets/licenses/Qt/qtbase-${Qt6_VERSION}.spdx" COPYONLY)
    endif()
    set_target_properties(agents_pc_team_client PROPERTIES
        QT_ANDROID_PACKAGE_SOURCE_DIR "${android_package_source}"
        QT_ANDROID_APP_ICON "@mipmap/ic_launcher"
        QT_ANDROID_EXTRA_LIBS "${android_openssl_dir}/libcrypto_3.so;${android_openssl_dir}/libssl_3.so")
    if(CMAKE_BUILD_TYPE STREQUAL "Release")
        set_target_properties(agents_pc_team_client PROPERTIES
            QT_ANDROID_PACKAGE_NAME "team.agentspc.client"
            QT_ANDROID_APP_NAME "Agents-PC Team"
            QT_ANDROID_VERSION_NAME "${PROJECT_VERSION}")
    endif()
endif()

if(WIN32)
    enable_language(RC)
    target_sources(agents_pc_team_client PRIVATE assets/app-icon.rc)

    set(AGENTS_PC_TEAM_WEBVIEW2_SDK "" CACHE PATH "Extracted Microsoft.Web.WebView2 NuGet package")
    if(AGENTS_PC_TEAM_WEBVIEW2_SDK)
        set(webview2_root "${AGENTS_PC_TEAM_WEBVIEW2_SDK}")
    else()
        include(FetchContent)
        FetchContent_Declare(agents_pc_team_webview2
            URL "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/1.0.3537.50"
            URL_HASH SHA256=5ea526bbd728adda0da4d31219267e96460494a427e4894c4e09d9f320f4b9aa
            DOWNLOAD_EXTRACT_TIMESTAMP TRUE
        )
        FetchContent_MakeAvailable(agents_pc_team_webview2)
        set(webview2_root "${agents_pc_team_webview2_SOURCE_DIR}")
    endif()
    if(NOT EXISTS "${webview2_root}/build/native/x64/WebView2LoaderStatic.lib" OR
        NOT EXISTS "${webview2_root}/build/native/include/WebView2.h" OR
        NOT EXISTS "${webview2_root}/LICENSE.txt" OR NOT EXISTS "${webview2_root}/NOTICE.txt")
        message(FATAL_ERROR "AGENTS_PC_TEAM_WEBVIEW2_SDK must point to an extracted Microsoft.Web.WebView2 SDK.")
    endif()
    target_include_directories(agents_pc_team_client SYSTEM PRIVATE "${webview2_root}/build/native/include")
    target_link_libraries(agents_pc_team_client PRIVATE advapi32 ole32 shlwapi
        "${webview2_root}/build/native/x64/WebView2LoaderStatic.lib")
    find_program(AGENTS_PC_TEAM_WINDEPLOYQT_EXECUTABLE
        NAMES windeployqt
        HINTS "${Qt6_DIR}/../../../bin"
        REQUIRED
    )
    add_custom_command(TARGET agents_pc_team_client POST_BUILD
        COMMAND "${AGENTS_PC_TEAM_WINDEPLOYQT_EXECUTABLE}"
            "$<TARGET_FILE:agents_pc_team_client>"
            --dir "$<TARGET_FILE_DIR:agents_pc_team_client>"
            --no-translations
        COMMENT "Deploying Qt runtime dependencies for agents_pc_team_client"
        VERBATIM
    )

    include(GNUInstallDirs)
    install(TARGETS agents_pc_team_client
        RUNTIME DESTINATION "${CMAKE_INSTALL_BINDIR}"
        CONFIGURATIONS Release
    )
    install(FILES "${PROJECT_SOURCE_DIR}/LICENSE"
        DESTINATION "." CONFIGURATIONS Release)
    install(FILES
        "${PROJECT_SOURCE_DIR}/licenses/Qt/LGPL-3.0-only.txt"
        "${PROJECT_SOURCE_DIR}/licenses/Qt/GPL-3.0-only.txt"
        "${PROJECT_SOURCE_DIR}/licenses/Qt/NOTICE.md"
        DESTINATION "licenses/Qt" CONFIGURATIONS Release)
    foreach(module IN ITEMS qtbase qtsvg)
        install(FILES "${Qt6_DIR}/../../../sbom/${module}-${Qt6_VERSION}.spdx"
            DESTINATION "licenses/Qt" CONFIGURATIONS Release OPTIONAL)
    endforeach()
    install(FILES "${webview2_root}/LICENSE.txt" "${webview2_root}/NOTICE.txt"
        DESTINATION "licenses/WebView2" CONFIGURATIONS Release)
    qt_generate_deploy_app_script(
        TARGET agents_pc_team_client
        OUTPUT_SCRIPT agents_pc_team_deploy_script
        INCLUDE_PLUGINS qsqlite
        NO_TRANSLATIONS
        NO_COMPILER_RUNTIME
    )
    install(CODE "
        if(CMAKE_INSTALL_CONFIG_NAME STREQUAL \"Release\")
            include(\"${agents_pc_team_deploy_script}\")
        endif()
    ")

    if(MSVC)
        set(CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS_SKIP TRUE)
        include(InstallRequiredSystemLibraries)
        install(PROGRAMS ${CMAKE_INSTALL_SYSTEM_RUNTIME_LIBS}
            DESTINATION "${CMAKE_INSTALL_BINDIR}"
            CONFIGURATIONS Release
        )
    endif()
endif()

if(MSVC)
    target_compile_options(agents_pc_team_client PRIVATE /W4 /permissive-)
else()
    target_compile_options(agents_pc_team_client PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(BUILD_TESTING)
    add_executable(agents_pc_team_roster_tests tests/coordination_roster_tests.cpp)
    target_compile_features(agents_pc_team_roster_tests PRIVATE cxx_std_20)
    target_include_directories(agents_pc_team_roster_tests PRIVATE src)
    target_link_libraries(agents_pc_team_roster_tests PRIVATE Qt6::Core)
    add_test(NAME agents_pc_team_roster_tests COMMAND agents_pc_team_roster_tests)
    set_tests_properties(agents_pc_team_roster_tests PROPERTIES
        ENVIRONMENT_MODIFICATION "PATH=path_list_prepend:$<TARGET_FILE_DIR:Qt6::Core>"
    )

    add_executable(agents_pc_team_local_session_tests
        tests/local_sessions_tests.cpp
        src/local_sessions.cpp
        src/session_index_sync.cpp
    )
    target_compile_features(agents_pc_team_local_session_tests PRIVATE cxx_std_20)
    target_include_directories(agents_pc_team_local_session_tests PRIVATE src)
    target_link_libraries(agents_pc_team_local_session_tests PRIVATE Qt6::Core Qt6::Sql Qt6::Network agents_pc_team_core)
    add_test(NAME agents_pc_team_client_tests COMMAND agents_pc_team_local_session_tests)
    set_tests_properties(agents_pc_team_client_tests PROPERTIES
        ENVIRONMENT_MODIFICATION
            "PATH=path_list_prepend:$<TARGET_FILE_DIR:Qt6::Core>;QT_PLUGIN_PATH=set:$<TARGET_FILE_DIR:Qt6::Core>/../plugins"
    )
endif()
