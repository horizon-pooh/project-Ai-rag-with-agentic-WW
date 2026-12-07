import {config as loadEnv} from "dotenv";
import {resolve} from "node:path";
import {Client} from "pg";
import {readConsoleMigrationConfig} from "../config/console-database.config.js";
import {migrateConsoleUp,planConsoleMigrations} from "../database/migrations.js";
import {databaseErrorCode} from "../database/postgres.js";

let client:Client|undefined;
try {
  const [action,...extra]=process.argv.slice(2);
  if((action!=="plan" && action!=="up") || extra.length)throw new Error("Expected plan or up");
  const values:NodeJS.ProcessEnv={};
  const result=loadEnv({path:".env.console-migration.local",processEnv:values,quiet:true});
  if(result.error)throw new Error("Missing Console migration environment file");
  client=new Client(readConsoleMigrationConfig(values));
  await client.connect();
  const directory=resolve("migrations-console");
  const details=action==="plan"?await planConsoleMigrations(client,directory):{applied:await migrateConsoleUp(client,directory)};
  console.log(JSON.stringify({status:"ok",action,...details},null,2));
} catch(error) {
  console.error(JSON.stringify({status:"failed",code:databaseErrorCode(error),
    message:"Console migration stopped. Check .env.console-migration.local, database/role, and migration checksums."}));
  process.exitCode=1;
} finally { await client?.end(); }
