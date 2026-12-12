import {readFile,mkdir,writeFile} from "node:fs/promises";
import {join} from "node:path";
import {parseArgs} from "node:util";
import {parse} from "dotenv";
import {createServerEnvironment} from "../deployment/server-config.js";
import {createConsoleContainerConfiguration} from "../../../console-api/src/deployment/console-container-config.js";
try {
  const {values:options}=parseArgs({options:{
    host:{type:"string"},
    console:{type:"string"},
    "env-file":{type:"string",default:".env"},
    "output-dir":{type:"string"},
  }});
  const source=parse(await readFile(options["env-file"],"utf8"));
  const role=options.console;
  const directory=options["output-dir"]??(role?"deploy-private/console":"deploy-private");
  let env:Record<string,string>;
  if(!options.host && (role==="api" || role==="worker" || role==="migration")){
    env=createConsoleContainerConfiguration(source,role);
  }else if(role===undefined){
    env=createServerEnvironment(source,options.host??"100.116.20.59");
  }else throw new Error("Invalid configuration flags");
  const path=join(directory,`${role??"api"}.json`);
  await mkdir(directory,{recursive:true,mode:0o700});
  await writeFile(path,JSON.stringify(env,null,2)+"\n",{flag:"wx",mode:0o600});
  console.log(JSON.stringify({status:"server_configuration_created",path,secret_printed:false}));
}catch{console.error(JSON.stringify({status:"server_configuration_failed",message:"ตรวจไฟล์ตั้งค่าเดิมและ host ส่วนตัว ไฟล์ปลายทางต้องยังไม่มี ไม่แสดงข้อมูลลับหรือเขียนทับค่าเดิม"}));process.exitCode=1;}
