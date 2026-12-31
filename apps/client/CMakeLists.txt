find_package(Qt6 6.12 REQUIRED COMPONENTS Widgets Network Sql Concurrent)

qt_add_executable(agents_pc_team_client
    src/main.cpp
    src/customer_page.cpp
    src/customer_page.hpp
    src/device_credentials.cpp
    src/device_credentials.hpp
    src/local_sessions.cpp
    src/local_sessions.hpp
    src/session_index_sync.cpp
    src/session_index_sync.hpp
    src/session_list.cpp
    src/session_list.hpp
)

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
    set_target_properties(agents_pc_team_client PROPERTIES
        QT_ANDROID_PACKAGE_SOURCE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/android"
        QT_ANDROID_EXTRA_LIBS "${android_openssl_dir}/libcrypto_3.so;${android_openssl_dir}/libssl_3.so")
    if(CMAKE_BUILD_TYPE STREQUAL "Release")
        set_target_properties(agents_pc_team_client PROPERTIES
            QT_ANDROID_PACKAGE_NAME "team.agentspc.client"
            QT_ANDROID_APP_NAME "Agents-PC Team"
            QT_ANDROID_VERSION_NAME "${PROJECT_VERSION}")
    endif()
endif()

if(WIN32)
    target_link_libraries(agents_pc_team_client PRIVATE advapi32)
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
