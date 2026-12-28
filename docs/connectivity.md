# Device connectivity and Sakura FRP

## Service reachability

The control plane runs on a server or an always-on team device. Windows and Android clients reach it through a configured public endpoint. Sakura FRP can provide the TCP tunnel that forwards this endpoint to the control-plane listener. Device identity, account ownership, task authorization, and service authentication stay inside the product protocol.

The existing mesh transport reference models FRP as a configured public `host:port` target. A remote-side `frpc` process maintains the tunnel. Transport startup validates the target and reports its configured state. Service-level health checks determine reachability and authentication outcomes.

## Sakura account management

The SakuraFrp-enabled dsh-Go fork contains a v4 API client. It uses `https://api.natfrp.com/v4/` with Bearer authentication and has account, node, and tunnel operations, including create, edit, migrate, and delete. The state layer stores the API token through a secure-secret-store interface.

Agents-PC Team will keep Sakura account management behind a transport-provider interface. A local client-side credential store supplies the API token to the Sakura API adapter. The task service receives only the configured tunnel endpoint and product device credentials. Logs and task records never contain the Sakura API token.

## Verification boundary

The Sakura-enabled dsh-Go reference is the `codex/sakura-frp-relay` branch at commit `9d4a3379fa1aac9875b070ac6a5143d9f081dc87`. Its working tree has user changes, and it was reviewed read-only. The source FRP transport's existing lifecycle and target-validation tests should accompany the adapter when imported. The C++ client currently has no Sakura settings page, secure credential store, FRP client, or control-plane endpoint configuration. Those capabilities remain pending implementation and device-level validation.
