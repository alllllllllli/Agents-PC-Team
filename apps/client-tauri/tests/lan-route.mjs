import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const [certPath, keyPath, cargo = "cargo"] = process.argv.slice(2);
if (!certPath || !keyPath) {
  throw new Error("Pass the certificate and key files for team.example.test.");
}
const tls = { cert: readFileSync(certPath), key: readFileSync(keyPath) };
const counts = { lan_post: 0, origin_post: 0, credential_on_probe: 0 };

async function startFixture(via) {
  const server = createServer(tls, (request, response) => {
    const deviceToken = request.headers["x-team-device-token"];
    let body = {
      via,
      host: request.headers.host,
      sni: request.socket.servername,
      credential: deviceToken === "fixture-device-token",
    };
    if (request.url === "/health") {
      if (deviceToken || request.headers["x-team-token"]) counts.credential_on_probe += 1;
      body = { service: "Agents-PC Team coordination", lan_instance: "fixture" };
    }
    if (request.url === "/counts") body = counts;
    if (request.method === "POST" && request.url === "/drop-post") counts[via + "_post"] += 1;
    if (via === "lan" && request.url === "/gateway-get") {
      response.writeHead(502);
      response.end();
      return;
    }
    if (via === "lan" && request.url?.startsWith("/drop-")) {
      request.resume();
      request.on("end", () => request.socket.destroy());
      return;
    }
    response.writeHead(200, { "content-type": "application/json" });
    response.end(JSON.stringify({ ok: true, ...body }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return server;
}

const origin = await startFixture("origin");
let candidate;
try {
  candidate = await startFixture("lan");
  const child = spawn(cargo, ["test", "--locked", "--lib", "https_route_identity_and_fallback", "--", "--ignored"], {
    cwd: fileURLToPath(new URL("../src-tauri/", import.meta.url)),
    env: {
      ...process.env,
      AGENTS_PC_TEAM_TEST_LAN_CERT: resolve(certPath),
      AGENTS_PC_TEAM_TEST_LAN_ORIGIN_PORT: String(origin.address().port),
      AGENTS_PC_TEAM_TEST_LAN_CANDIDATE_PORT: String(candidate.address().port),
    },
    stdio: "inherit",
  });
  const [code] = await once(child, "exit");
  process.exitCode = code ?? 1;
} finally {
  origin.close();
  candidate?.close();
}
