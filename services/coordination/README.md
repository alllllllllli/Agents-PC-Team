# Coordination service

This service hosts the shared task board and the task lease, handoff, evidence, and acceptance paths. It currently carries the tested board engine from the dsh-team-mesh reference. Product-level account/session APIs and the product-agent identity adapter are still pending.

## Run

Provide `AGENTS_PC_TEAM_BOARD_TOKEN` through the deployment's protected environment before starting. The service refuses startup when the token is missing or shorter than 32 bytes. Do not store the token in repository configuration or command history. `AGENTS_PC_TEAM_READ_TOKEN` can set a separate read token.

```powershell
npm start
```

The product entry point uses `AGENTS_PC_TEAM_*` configuration and stores the board at `%LOCALAPPDATA%\Agents-PC-Team\coordination\team.db` by default on Windows. `AGENTS_PC_TEAM_DATA_DIR` can select another directory. The service binds to `127.0.0.1:13090` by default, which allows a local FRP client to forward the listener.

Session-index routes are available only after setting `AGENTS_PC_TEAM_DEVICE_CREDENTIALS` to a JSON array of deployment-preconfigured account/device token mappings. This configuration is an integration hook and does not provide an interactive registration or pairing flow. Each entry contains `account_id`, `device_id`, and a unique token with at least 32 bytes. The matching device sends that token in the `x-team-device-token` header. The service maps each token to its configured account and device. Missing credentials leave session-index authentication unavailable, and malformed configuration stops service startup. The C++ client uploads changed metadata through the POST route and downloads account-scoped changes through the GET route. The Android UI target builds, while Android local-session discovery and on-device execution remain unverified.

Run the imported service tests from this directory with:

```powershell
npm test
```

Configuration and API behavior are documented in [the migration note](UPSTREAM.md). The copied source remains under its MIT license.
