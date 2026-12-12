import assert from "node:assert/strict";
import {test} from "node:test";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {mkdtemp,mkdir,writeFile,readFile,copyFile,rm,chmod,stat} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join,resolve} from "node:path";
import {createHash} from "node:crypto";
const exec=promisify(execFile);
test("แพ็ก release เฉพาะ commit โดยไม่รวมไฟล์ส่วนตัว",async t=>{
 const dir=await mkdtemp(join(tmpdir(),"search-release-")),app=join(dir,"Search-System");
 try{
  await mkdir(join(app,"scripts"),{recursive:true});await copyFile(resolve("scripts/package-search-release.sh"),join(app,"scripts/package-search-release.sh"));await writeFile(join(app,"package.json"),'{"name":"release-fixture"}');await writeFile(join(app,".gitignore"),".env\n/deploy-private/\n/reports/\n");await writeFile(join(app,"README.md"),"fixture\n");
  await exec("git",["init","-q",dir]);await exec("git",["-C",dir,"add","Search-System"]);await exec("git",["-C",dir,"-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","fixture"]);
  const rev=(await exec("git",["-C",dir,"rev-parse","HEAD"])).stdout.trim();await writeFile(join(app,".env"),"SECRET=must-not-be-packed");await mkdir(join(app,"reports"));await writeFile(join(app,"reports/private.json"),"must-not-be-packed");
  await t.test("แพ็กตรวจ checksum และ revision ได้",async()=>{await exec("bash",[join(app,"scripts/package-search-release.sh")],{cwd:app});const archive=join(app,"deploy-private/releases",rev+".tar.gz"),bytes=await readFile(archive),checksum=await readFile(archive+".sha256","utf8");assert.equal(checksum,createHash("sha256").update(bytes).digest("hex")+"  "+rev+".tar.gz\n");const list=(await exec("tar",["-tzf",archive])).stdout;assert.ok(list.includes("Search-System/package.json"));assert.ok(!list.includes("Search-System/.env"));assert.ok(!list.includes("reports/"));const found=await exec("bash",["-c",'gzip -cd "$1" | git get-tar-commit-id',"test",archive]);assert.equal(found.stdout.trim(),rev);assert.equal((await stat(archive)).mode&0o077,0);});
  await t.test("ไม่ทับ release เดิม",async()=>{await assert.rejects(exec("bash",[join(app,"scripts/package-search-release.sh")],{cwd:app}));});
  await t.test("งานยังไม่ commit หยุดแพ็ก",async()=>{await writeFile(join(app,"README.md"),"changed");await assert.rejects(exec("bash",[join(app,"scripts/package-search-release.sh")],{cwd:app}));await exec("git",["-C",dir,"restore","Search-System/README.md"]);});
  await t.test("ไฟล์ลับที่เผลอ track ทำให้แพ็กหยุด",async()=>{await exec("git",["-C",dir,"add","-f","Search-System/.env"]);await exec("git",["-C",dir,"-c","user.name=Test","-c","user.email=test@example.invalid","commit","-qm","private-fixture"]);await assert.rejects(exec("bash",[join(app,"scripts/package-search-release.sh")],{cwd:app}));});
 }finally{await rm(dir,{recursive:true,force:true});}
});
test("Compose wrapper preserves argument boundaries and never sources private metadata",async()=>{
 const dir=await mkdtemp(join(tmpdir(),"compose-wrapper-"));
 try{
  const marker=join(dir,"unexpected"),config=join(dir,"settings with spaces.env");
  await writeFile(config,"touch "+marker+"\n");
  await writeFile(join(dir,"sudo"),"#!/bin/sh\nprintf '%s\\n' \"$@\"\n");
  await chmod(join(dir,"sudo"),0o700);
  const {stdout}=await exec("bash",[resolve("deploy/compose.sh"),"logs","--tail","50","api"],{env:{...process.env,SEARCH_COMPOSE_ENV:config,PATH:dir+":"+process.env.PATH}});
  const args=stdout.trim().split("\n");
  assert.deepEqual(args.slice(0,4),["docker","compose","--env-file",config]);
  assert.equal(args[args.indexOf("-f")+1],resolve("compose.search-api.yaml"));
  assert.deepEqual(args.slice(-4),["logs","--tail","50","api"]);
  const {stdout:embedding}=await exec("bash",[resolve("deploy/compose.sh"),"--embedding","ps"],{env:{...process.env,SEARCH_COMPOSE_ENV:config,PATH:dir+":"+process.env.PATH}});
  const embeddingArgs=embedding.trim().split("\n");
  assert.equal(embeddingArgs[embeddingArgs.indexOf("--project-name")+1],"embedding-model");
  assert.equal(embeddingArgs[embeddingArgs.indexOf("-f")+1],resolve("compose.embedding.yaml"));
  assert.equal(embeddingArgs.at(-1),"ps");
  await assert.rejects(stat(marker));
 }finally{await rm(dir,{recursive:true,force:true});}
});
