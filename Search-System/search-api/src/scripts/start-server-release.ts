import {loadServerEnvironment,applyServerEnvironment} from "../../../shared/src/deployment/server-config.js";
import {readDatabaseConfig} from "../../../shared/src/config/database.config.js";
try{
 if(process.versions.node.split(".")[0]!=="24")throw new Error("Require tested Node major");
 const file=process.env.SEARCH_SERVER_CONFIG;if(!file)throw new Error("Require private configuration");
  const env=await loadServerEnvironment(file);
  if(!readDatabaseConfig(env))throw new Error("Require PostgreSQL");
 applyServerEnvironment(env);await import("../server.js");
}catch{console.error(JSON.stringify({status:"server_start_failed",message:"ตรวจ config และใช้ server:check ก่อนเปิด API ไม่แสดงข้อมูลลับหรือข้อผิดพลาดดิบ"}));process.exitCode=1;}
