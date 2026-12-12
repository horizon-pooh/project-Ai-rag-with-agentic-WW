// Check Docker's fixed binding before the shared API startup gate.
import { loadServerEnvironment } from "../dist/shared/src/deployment/server-config.js";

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

// Keep config validation hard; dependency checks recover after process startup.
await import("../dist/search-api/src/scripts/start-server-release.js");
