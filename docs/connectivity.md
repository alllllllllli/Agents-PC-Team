# Device connectivity and Sakura FRP

Run coordination on a server or an always-on PC. Windows and Android connect to the same HTTPS origin. Sakura FRP can expose a local HTTPS reverse proxy through a TCP tunnel. Device pairing, account ownership and task authorization use the coordination service's credentials.

## Check a coordination endpoint

The service starts on port 13090 by default. A reverse proxy can terminate TLS and forward requests to the service on loopback, with a Sakura TCP tunnel targeting the reverse proxy's TLS listener.

```powershell
node services/connectivity/sakura.mjs probe --origin https://team.example.com:443
```

The probe requires a successful HTTPS response from `/health` with the service name `Agents-PC Team coordination`. For a deployment that uses a private CA, pass its PEM certificate with `--ca-file`. Certificate and hostname verification remain enabled. The Windows and Android clients need to trust the same endpoint certificate chain when pairing.

## Manage a Sakura tunnel

Run these commands on the machine where you administer Sakura FRP. The API token is read from the command's process environment. For example, in PowerShell 7 enter the token at a masked prompt.

```powershell
$env:AGENTS_PC_TEAM_SAKURA_API_TOKEN = Read-Host 'Sakura FRP API token' -MaskInput
node services/connectivity/sakura.mjs account
node services/connectivity/sakura.mjs nodes
node services/connectivity/sakura.mjs tunnels
Remove-Item Env:AGENTS_PC_TEAM_SAKURA_API_TOKEN
```

To create a tunnel, set the environment variable again and use the node ID returned by `nodes`. The TCP example points to a reverse proxy listening at `127.0.0.1:8443`. Start the tunnel with the Sakura FRP client on that machine, then probe the public host and port over HTTPS.

```powershell
node services/connectivity/sakura.mjs create --name agents-pc-team --type tcp --node 123 --local-port 8443
node services/connectivity/sakura.mjs tunnels
node services/connectivity/sakura.mjs edit --id 456 --note 'Agents-PC Team coordination'
node services/connectivity/sakura.mjs --help
Remove-Item Env:AGENTS_PC_TEAM_SAKURA_API_TOKEN
```

The adapter follows the Sakura v4 client in the dsh-Go fork, branch `codex/sakura-frp-relay`, commit `9d4a3379fa1aac9875b070ac6a5143d9f081dc87`. Local tests cover the API request shapes and coordination probe. Live verification requires a Sakura tunnel pointing to an Agents-PC Team deployment.

## Revoke a paired device

In the Qt client, open **团队**, select the device under **设备**, and choose **撤销设备配对…**. Confirm the device name and enter the owner token when prompted. The coordination service removes the device from the roster and rejects its old token. Revoking the device running the client also clears its local pairing. To reconnect a revoked device, generate a new pairing code. The service gives the device a new device ID when it pairs again.

## Back up and restore the coordination service

Stop the coordination service cleanly before copying its state. The service stores tasks and customer requests, paired devices and agent identities, and session indexes in three SQLite databases under `AGENTS_PC_TEAM_DATA_DIR/coordination`. Copy the entire data directory while the service is stopped so the databases and local audit records describe the same point in time. The default data directory on Windows is `%LOCALAPPDATA%\Agents-PC-Team`. On Linux it is `$XDG_STATE_HOME/agents-pc-team`, or `~/.local/state/agents-pc-team` if `XDG_STATE_HOME` is unset.

Keep the deployment settings separately, including the owner account ID, owner and read tokens, any configured device credentials, and the HTTPS endpoint configuration. Protect both copies since the service state includes customer requests and task evidence.

Restore into a new data directory and point `AGENTS_PC_TEAM_DATA_DIR` at that copy. Start with the original owner account ID and deployment settings. Verify `/health`, an authenticated heartbeat from a paired device, and the latest expected index and task results before switching the endpoint back to production traffic. Keep the prior data directory for rollback. When restoring an older backup, reapply any device revocations made after its timestamp before reopening the endpoint.

Run `npm --prefix services/coordination run smoke` from the repository root to exercise this copy-and-restart procedure with temporary data. It checks that a paired device retains its identity, a previously revoked device is rejected, and the session index, accepted evidence, and customer-visible result survive the restore.
