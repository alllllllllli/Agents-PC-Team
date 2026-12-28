add_library(agents_pc_team_contracts INTERFACE)
target_include_directories(agents_pc_team_contracts INTERFACE include)
target_compile_features(agents_pc_team_contracts INTERFACE cxx_std_20)

if(BUILD_TESTING)
    add_executable(agents_pc_team_contract_tests tests/team_model_tests.cpp)
    target_link_libraries(agents_pc_team_contract_tests PRIVATE agents_pc_team_contracts)
    add_test(NAME agents_pc_team_contract_tests COMMAND agents_pc_team_contract_tests)
endif()
