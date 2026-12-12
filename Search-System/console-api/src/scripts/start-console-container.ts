import {applyConsoleContainerApiEnvironment,loadConsoleContainerEnvironment} from "../deployment/console-container-config.js";

try {
  const file=process.env.CONSOLE_API_CONFIG_FILE;
  if(!file)throw new Error("Missing Console API configuration mount");
  const behindLocalProxy=process.env.CONSOLE_LOCAL_PROXY_ENABLED==="true";
  applyConsoleContainerApiEnvironment(await loadConsoleContainerEnvironment(file,"api",behindLocalProxy));
  await import("../../../search-api/src/server.js");
} catch {
  console.error(JSON.stringify({status:"console_start_failed",message:"Check the owned private Console API configuration mount."}));
  process.exitCode=1;
}
