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
