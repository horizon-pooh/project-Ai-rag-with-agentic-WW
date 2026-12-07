import {config as loadEnv} from "dotenv";
import {Client} from "pg";
import {readConsoleMigrationConfig} from "../config/console-database.config.js";
import {databaseErrorCode} from "../database/postgres.js";
import {bootstrapConsoleAdmin} from "../repositories/console-auth.repository.js";
import {ADMIN_USERNAME,hashAdminPassword} from "../services/console-credentials.js";

async function readPassword():Promise<string> {
  if(process.stdin.isTTY)throw new Error("Pipe the password via stdin instead of typing it in the CLI");
  const chunks:Buffer[]=[];
  let size=0;
  for await (const chunk of process.stdin as AsyncIterable<Buffer>) {
    size+=chunk.length;
    if(size>514)throw new Error("Initial administrator password is too long");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8",{fatal:true}).decode(Buffer.concat(chunks)).replace(/\r?\n$/,"");
}

let client:Client|undefined;
try {
  const [username,...extra]=process.argv.slice(2);
  if(!username || !ADMIN_USERNAME.test(username) || extra.length)throw new Error("Expected one administrator username");
  const values:NodeJS.ProcessEnv={};
  const result=loadEnv({path:".env.console-migration.local",processEnv:values,quiet:true});
  if(result.error)throw new Error("Missing Console migration environment file");
  client=new Client(readConsoleMigrationConfig(values));
  const passwordHash=await hashAdminPassword(await readPassword());
  await client.connect();
  const admin=await bootstrapConsoleAdmin(client,username,passwordHash);
  console.log(JSON.stringify({status:"created",admin}));
} catch(error) {
  console.error(JSON.stringify({status:"failed",code:databaseErrorCode(error),
    message:"Console bootstrap stopped. Check the first-admin state, migration config, username and stdin password."}));
  process.exitCode=1;
} finally {await client?.end();}
