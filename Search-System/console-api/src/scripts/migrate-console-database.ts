import {resolve} from "node:path";
import {Client} from "pg";
import {readConsoleMigrationConfig} from "../config/console-database.config.js";
import {migrateConsoleUp,planConsoleMigrations} from "../../../shared/src/database/migrations.js";
import {databaseErrorCode} from "../../../shared/src/database/postgres.js";
import {loadConsoleMigrationEnvironment} from "../deployment/console-container-config.js";

let client:Client|undefined;
try {
  const [action,...extra]=process.argv.slice(2);
  if((action!=="plan" && action!=="up") || extra.length)throw new Error("Expected plan or up");
  const values=await loadConsoleMigrationEnvironment();
  client=new Client(readConsoleMigrationConfig(values));
  await client.connect();
  const directory=resolve("migrations-console");
  const details=action==="plan"?await planConsoleMigrations(client,directory):{applied:await migrateConsoleUp(client,directory)};
  console.log(JSON.stringify({status:"ok",action,...details},null,2));
} catch(error) {
  console.error(JSON.stringify({status:"failed",code:databaseErrorCode(error),
     message:"Console migration stopped. Check the private migration config, database/role, and checksums."}));
  process.exitCode=1;
} finally { await client?.end(); }
