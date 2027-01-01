# Coordination service

This service hosts the shared task board and the task lease, handoff, evidence, and acceptance paths. It currently carries the tested board engine from the dsh-team-mesh reference. Product-level account/session APIs and the product-agent identity adapter are still pending.

## Run

Use Bun 1.5.0 or later to run the JavaScript coordination service. From the repository root on Windows, `start-coordination.cmd` starts Bun and generates a fresh owner token. Run `start-coordination.cmd -Node` to use Node.js 22.5 or later instead.

For direct startup, provide `AGENTS_PC_TEAM_BOARD_TOKEN` through the deployment's protected environment. The service requires a token of at least 32 bytes. Keep it out of repository configuration and command history. Set `AGENTS_PC_TEAM_READ_TOKEN` if a separate read token is needed.

```powershell
bun run start
```

Run `npm run start:node` from this directory for direct startup with Node.js. Both runtimes use the same `AGENTS_PC_TEAM_*` settings and default address of `127.0.0.1:13090`, which allows a local FRP client to forward the listener. Direct startup stores the board at `%LOCALAPPDATA%\Agents-PC-Team\coordination\team.db` by default on Windows. The Windows launcher uses `F:\Agents-PC-Team-data` by default when the repository is on F:. Set `AGENTS_PC_TEAM_DATA_DIR` to select a different directory.

Session-index routes are available only after setting `AGENTS_PC_TEAM_DEVICE_CREDENTIALS` to a JSON array of deployment-preconfigured account/device token mappings. This configuration is an integration hook and does not provide an interactive registration or pairing flow. Each entry contains `account_id`, `device_id`, and a unique token with at least 32 bytes. The matching device sends that token in the `x-team-device-token` header. The service maps each token to its configured account and device. Missing credentials leave session-index authentication unavailable, and malformed configuration stops service startup. The C++ client uploads changed metadata through the POST route and downloads account-scoped changes through the GET route. The Android UI target builds, while Android local-session discovery and on-device execution remain unverified.

Run the full service tests with Node.js from this directory.

```powershell
npm test
```

Configuration and API behavior are documented in [the migration note](UPSTREAM.md). The copied source remains under its MIT license.
