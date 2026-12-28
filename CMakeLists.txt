cmake_minimum_required(VERSION 3.24)

project(AgentsPcTeam VERSION 0.1.0 LANGUAGES CXX)

include(CTest)

add_subdirectory(packages/contracts)
add_subdirectory(packages/core)

option(AGENTS_PC_TEAM_BUILD_CLIENT "Build the shared native Windows/Android client" OFF)
if(AGENTS_PC_TEAM_BUILD_CLIENT)
    add_subdirectory(apps/client)
endif()
