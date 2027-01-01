# Device connectivity and Sakura FRP

Run coordination on a server or an always-on PC. Windows and Android connect to the same HTTPS origin. A Sakura FRP TCP tunnel can forward directly to the coordination service's HTTPS listener. Device pairing, account ownership and task authorization use the coordination service's credentials.

## Use Sakura-managed HTTPS

Use a dedicated SakuraFrp TCP tunnel and a Sakura `nyat.app` hostname for a public deployment that uses Sakura's certificate. Run the coordination service and the Sakura launcher on the same machine.

1. Start coordination with `tools/start-coordination.ps1`. Keep `AGENTS_PC_TEAM_HOST` set to `127.0.0.1`, set `AGENTS_PC_TEAM_PORT` to `13090`, and leave the two `AGENTS_PC_TEAM_TLS_*` settings unset for this deployment. The launcher generates an owner key for the current run.
2. Create a dedicated `agents-pc-team` TCP tunnel for `127.0.0.1:13090` in the Sakura dashboard. Set **自动 HTTPS** to **自动** before starting the tunnel. The Sakura launcher terminates HTTPS and sends the request to the coordination service on loopback.
3. In **子域绑定**, apply for a `nyat.app` subdomain and bind a hostname to the new tunnel. Start or restart the tunnel and wait for the launcher log to confirm it loaded the certificate for that hostname. Sakura documents this in its [domain binding guide](https://doc.natfrp.com/bestpractice/domain-bind.html).
4. Run the [HTTPS endpoint probe](#check-a-coordination-endpoint) against the HTTPS address printed by the launcher, including the public port. Use that same address in Windows Tauri and Android Eta, then follow the [public acceptance checks](acceptance.md#verify-the-public-https-deployment) from a separate network.

For automatic LAN routing, enable Sakura's [local access feature](https://doc.natfrp.com/frpc/manual.html#feature-local-access) on the same TCP tunnel. It listens on the public port on the frpc host and uses the same certificate for LAN traffic. Set `AGENTS_PC_TEAM_LAN_PORT` to that port and restart coordination so the apps can discover it. Limit the frpc listener to the intended LAN interface or restrict inbound traffic to the LAN with the host firewall. Keep the `nyat.app` HTTPS address configured in both apps. They use the same hostname for TLS validation when connecting directly to the LAN address.

## Start the HTTPS listener

Provide a PEM certificate chain and its PEM private key. The leaf certificate must cover the public hostname used by both clients. Enter the owner token at a masked prompt in PowerShell 7.

```powershell
$env:AGENTS_PC_TEAM_BOARD_TOKEN = Read-Host 'Coordination owner token' -MaskInput
$env:AGENTS_PC_TEAM_PORT = '8443'
$env:AGENTS_PC_TEAM_TLS_CERT_FILE = 'F:\team-deployment\fullchain.pem'
$env:AGENTS_PC_TEAM_TLS_KEY_FILE = 'F:\team-deployment\privkey.pem'
bun --cwd services/coordination run start
```

The listener defaults to `127.0.0.1`, so run the Sakura client on the same host. The service requires TLS 1.2 or newer on network interfaces. Both PEM files are required for HTTPS and are loaded at startup. Restart the service after replacing the files. A deployment with its own HTTPS reverse proxy can leave the two TLS settings unset and forward to the service's loopback HTTP port, `13090` by default.

## Prefer the local network

Keep the same configured HTTPS address on Windows and Android. After pairing, clients can check the local addresses advertised by that service. They use a directly reachable local address when its TLS certificate is valid for the configured hostname and the service identity matches. The **团队** page shows the selected route. If the local connection is lost, later requests return to the configured address. Credentials and the configured address do not change when switching routes.

For a coordination service that terminates TLS itself, set `AGENTS_PC_TEAM_HOST` to the coordination host's LAN address or `0.0.0.0` and use the same certificate and TLS listener for local clients and the Sakura tunnel. A local reverse proxy can advertise its HTTPS port explicitly with `AGENTS_PC_TEAM_LAN_PORT`. Limit inbound traffic to the LAN with the host firewall if the machine also has a public interface. Automatic local routing requires a configured, trusted HTTPS address and an initial successful discovery. Windows on the service host can still use loopback HTTP for local development.

## Check a coordination endpoint

Start the tunnel and check that its public HTTPS origin reaches coordination.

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

To create a tunnel, set the environment variable again and use the node ID returned by `nodes`. The TCP example targets the HTTPS listener at `127.0.0.1:8443`. Start the tunnel with the Sakura FRP client on that machine, then probe the public host and port over HTTPS.

```powershell
node services/connectivity/sakura.mjs create --name agents-pc-team --type tcp --node 123 --local-port 8443
node services/connectivity/sakura.mjs tunnels
node services/connectivity/sakura.mjs edit --id 456 --note 'Agents-PC Team coordination'
node services/connectivity/sakura.mjs --help
Remove-Item Env:AGENTS_PC_TEAM_SAKURA_API_TOKEN
```

The adapter follows the Sakura v4 client in the dsh-Go fork, branch `codex/sakura-frp-relay`, commit `9d4a3379fa1aac9875b070ac6a5143d9f081dc87`. Local tests cover the API request shapes and coordination probe. Live verification requires a Sakura tunnel pointing to an Agents-PC Team deployment.

Run `account` and `tunnels` before creating the project tunnel to check the account's tunnel quota and identify a free slot. Record the final HTTPS origin and verify it from both clients using the [acceptance guide](acceptance.md).

## Revoke a paired device

In the Qt client, open **团队**, select the device under **设备**, and choose **撤销设备配对…**. Confirm the device name and enter the owner token when prompted. The coordination service removes the device from the roster and rejects its old token. Revoking the device running the client also clears its local pairing. To reconnect a revoked device, generate a new pairing code. The service gives the device a new device ID when it pairs again.

## Back up and restore the coordination service

Stop the coordination service cleanly before copying its state. The service stores tasks and customer requests, paired devices and agent identities, and session indexes in three SQLite databases under `AGENTS_PC_TEAM_DATA_DIR/coordination`. Copy the entire data directory while the service is stopped so the databases and local audit records describe the same point in time. The default data directory on Windows is `%LOCALAPPDATA%\Agents-PC-Team`. On Linux it is `$XDG_STATE_HOME/agents-pc-team`, or `~/.local/state/agents-pc-team` if `XDG_STATE_HOME` is unset.

Keep the deployment settings separately, including the owner account ID, owner and read tokens, any configured device credentials, and the HTTPS endpoint configuration. Protect both copies since the service state includes customer requests and task evidence.

Restore into a new data directory and point `AGENTS_PC_TEAM_DATA_DIR` at that copy. Start with the original owner account ID and deployment settings. Verify `/health`, an authenticated heartbeat from a paired device, and the latest expected index and task results before switching the endpoint back to production traffic. Keep the prior data directory for rollback. When restoring an older backup, reapply any device revocations made after its timestamp before reopening the endpoint.

Run `npm --prefix services/coordination run smoke` from the repository root to exercise this copy-and-restart procedure with temporary data. It checks that a paired device retains its identity, a previously revoked device is rejected, and the session index, accepted evidence, and customer-visible result survive the restore.
