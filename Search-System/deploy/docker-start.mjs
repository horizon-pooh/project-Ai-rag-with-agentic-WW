// Keep Docker's fixed binding separate from the existing systemd launcher.
import { loadServerEnvironment } from "../dist/deployment/server-config.js";

try {
  const path = process.env.SEARCH_SERVER_CONFIG;
  if (!path) throw new Error("Missing configuration");
  const config = await loadServerEnvironment(path);
  if (config.HOST !== "100.116.20.59" || config.PORT !== "3100") {
    throw new Error("Unexpected Docker binding");
  }
} catch {
  console.error(JSON.stringify({
    status: "docker_config_blocked",
    message: "Require an owned private config with HOST=100.116.20.59 and PORT=3100; no secrets are logged."
  }));
  process.exit(1);
}

// Preserve the existing read-only DB/model startup gate and signal handling.
await import("../dist/scripts/start-server-release.js");
