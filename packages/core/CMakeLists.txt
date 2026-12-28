add_library(agents_pc_team_core
    src/session_catalog.cpp
)

target_compile_features(agents_pc_team_core PUBLIC cxx_std_20)
target_link_libraries(agents_pc_team_core PUBLIC agents_pc_team_contracts)
target_include_directories(agents_pc_team_core
    PUBLIC
        $<BUILD_INTERFACE:${CMAKE_CURRENT_SOURCE_DIR}/include>
        $<INSTALL_INTERFACE:include>
)

if(MSVC)
    target_compile_options(agents_pc_team_core PRIVATE /W4 /permissive-)
else()
    target_compile_options(agents_pc_team_core PRIVATE -Wall -Wextra -Wpedantic)
endif()

if(BUILD_TESTING)
    add_executable(agents_pc_team_core_tests tests/session_catalog_tests.cpp)
    target_link_libraries(agents_pc_team_core_tests PRIVATE agents_pc_team_core)
    add_test(NAME agents_pc_team_core_tests COMMAND agents_pc_team_core_tests)
endif()
