import {randomUUID} from "node:crypto";
import type {Pool,PoolClient} from "pg";
import {configurationApplyMode,diffConfiguration,validateConfiguration,type ConfigurationApplyMode,
  type ConfigurationIssue,type ConfigurationValues} from "../config/console-configuration.js";

type Actor={id:string;requestId:string};
type Validation={ok:boolean;issues:ConfigurationIssue[];version_id:string|null};
type Version={id:string;number:string;kind:"baseline"|"validated";settings:ConfigurationValues;
  base_version:string|null;restored_from:string|null;created_at:Date;request_id:string};
type State={active_version:string;draft_id:string|null;draft_revision:number|null;
  draft_values:ConfigurationValues|null;restored_from:string|null;validation:Validation|null};
type Draft={id:string;revision:number;settings:ConfigurationValues;restored_from:string|null;validation:Validation|null};

const versionFields="id,number,kind,settings,base_version,restored_from,created_at,request_id";
const activationFields="id,version_id,mode,request_id,requested_at,api_ack_at,worker_ack_at,completed_at";
type Activation={id:string;version_id:string;mode:ConfigurationApplyMode;request_id:string;requested_at:Date;
  api_ack_at:Date|null;worker_ack_at:Date|null;completed_at:Date|null};
type PendingActivation=Activation & {requesting_api:string;api_instance:string|null};
const clearDraft="draft_id=NULL,draft_revision=NULL,draft_values=NULL,restored_from=NULL,validation=NULL";
export class ConfigurationConflict extends Error {}

export function createConsoleConfiguration(database:Pick<Pool,"connect">,effective:()=>ConfigurationValues) {
  async function transaction<T>(readOnly:boolean,work:(client:PoolClient)=>Promise<T>) {
    const client=await database.connect();
    let reusable=false;
    try {
      await client.query(readOnly?"BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY":"BEGIN");
      if(!readOnly)await client.query("SELECT pg_advisory_xact_lock(18000,56)");
      const result=await work(client);
      await client.query("COMMIT");
      reusable=true;
      return result;
    } catch(error) {
      if(error instanceof ConfigurationConflict){
        try {await client.query("ROLLBACK");reusable=true;}
        catch {/* A connection that failed to roll back is discarded. */}
      }
      throw error;
    } finally {client.release(!reusable);}
  }

  async function findVersion(client:PoolClient,id:string) {
    const {rows:[version]}=await client.query<Version>(`SELECT ${versionFields} FROM search_console.configuration_versions WHERE id=$1`,[id]);
    return version??null;
  }

  async function workspace(client:PoolClient) {
    const {rows:[state]}=await client.query<State>("SELECT * FROM search_console.configuration_state WHERE singleton");
    const active=state?await findVersion(client,state.active_version):null;
    if(state && !active)throw new Error("Missing configuration baseline");
    const {rows:[activation]}=await client.query<Activation>(`SELECT ${activationFields}
      FROM search_console.configuration_activations ORDER BY (completed_at IS NULL) DESC,requested_at DESC,id DESC LIMIT 1`);
    const matchesEffective=!active || diffConfiguration(active.settings,effective()).length===0;
    const draft:Draft|null=state?.draft_id?{id:state.draft_id,revision:state.draft_revision!,settings:state.draft_values!,
      restored_from:state.restored_from,validation:matchesEffective || !state.validation?.ok ||
        (activation && !activation.completed_at)?state.validation:null}:null;
    return {active,draft,activation:activation??null,diff:draft && active?diffConfiguration(active.settings,draft.settings):[],
      matches_effective:matchesEffective};
  }

  async function checkedDraft(client:PoolClient,id:string,revision:number) {
    const current=await workspace(client);
    if(!current.active || current.draft?.id!==id || current.draft.revision!==revision ||
      (current.activation && !current.activation.completed_at))throw new ConfigurationConflict();
    return {active:current.active,draft:current.draft};
  }

  async function openDraft(client:PoolClient,actor:Actor,source:Version|null) {
    const {active,draft,activation}=await workspace(client);
    if(draft || (activation && !activation.completed_at))throw new ConfigurationConflict();
    if(!active){
      const id=randomUUID();
      await client.query(`INSERT INTO search_console.configuration_versions(id,kind,settings,actor_id,request_id)
        VALUES($1,'baseline',$2,$3,$4)`,[id,effective(),actor.id,actor.requestId]);
      await client.query("INSERT INTO search_console.configuration_state(active_version) VALUES($1)",[id]);
    }
    await client.query(`UPDATE search_console.configuration_state SET draft_id=$1,draft_revision=1,
      draft_values=$2,restored_from=$3,validation=NULL WHERE singleton`,
    [randomUUID(),source?.settings??active?.settings??effective(),source?.id??null]);
    return workspace(client);
  }

  return {
    read:()=>transaction(true,workspace),
    runtimeTarget(){
      return transaction(true,async client=>{
        const {rows:[state]}=await client.query<Pick<State,"active_version">>(
          "SELECT active_version FROM search_console.configuration_state WHERE singleton");
        const {rows:[pending]}=await client.query<PendingActivation>(`SELECT ${activationFields},requesting_api,api_instance
          FROM search_console.configuration_activations WHERE completed_at IS NULL`);
        return {active:state?await findVersion(client,state.active_version):null,
          pending:pending?{...pending,version:(await findVersion(client,pending.version_id))!}:null};
      });
    },
    activate(id:string,revision:number,versionId:string,mode:ConfigurationApplyMode,instance:string,actor:Actor){
      return transaction(false,async client=>{
        const {active,draft}=await checkedDraft(client,id,revision);
        const version=draft.validation?.version_id===versionId?await findVersion(client,versionId):null;
        if(!version || version.kind!=="validated" || version.base_version!==active.id ||
          validateConfiguration(active.settings,version.settings,effective()).length ||
          mode!==configurationApplyMode(active.settings,version.settings))
          throw new ConfigurationConflict();
        await client.query(`INSERT INTO search_console.configuration_activations(id,version_id,mode,requested_by,request_id,requesting_api)
          VALUES($1,$2,$3,$4,$5,$6)`,[randomUUID(),versionId,mode,actor.id,actor.requestId,instance]);
        return workspace(client);
      });
    },
    acknowledge(id:string,instance:string){
      return transaction(false,async client=>{
        const {rows:[pending]}=await client.query<PendingActivation>(`UPDATE search_console.configuration_activations
          SET api_ack_at=CASE WHEN api_instance=$2 THEN api_ack_at ELSE clock_timestamp() END,api_instance=$2
          WHERE id=$1 AND completed_at IS NULL AND (mode='runtime_rebuild' OR requesting_api<>$2)
          RETURNING ${activationFields},requesting_api,api_instance`,[id,instance]);
        if(pending?.worker_ack_at){
          await client.query(`UPDATE search_console.configuration_state SET active_version=$1,${clearDraft}
            WHERE singleton`,[pending.version_id]);
          await client.query("UPDATE search_console.configuration_activations SET completed_at=clock_timestamp() WHERE id=$1",[id]);
        }
      });
    },
    versions(before:string|null){
      return transaction(true,async client=>{
        const {rows}=await client.query<Version>(`SELECT ${versionFields} FROM search_console.configuration_versions
          WHERE ($1::bigint IS NULL OR number<$1) ORDER BY number DESC LIMIT 51`,[before]);
        return {items:rows.slice(0,50),next_before:rows.length>50?rows[49]!.number:null};
      });
    },
    create(actor:Actor){return transaction(false,client=>openDraft(client,actor,null));},
    restore(id:string,actor:Actor){
      return transaction(false,async client=>{
        const version=await findVersion(client,id);
        return version?openDraft(client,actor,version):null;
      });
    },
    edit(id:string,revision:number,settings:ConfigurationValues){
      return transaction(false,async client=>{
        await checkedDraft(client,id,revision);
        await client.query(`UPDATE search_console.configuration_state SET draft_values=$1,
          draft_revision=draft_revision+1,validation=NULL WHERE singleton`,[settings]);
        return workspace(client);
      });
    },
    validate(id:string,revision:number,actor:Actor){
      return transaction(false,async client=>{
        const {active,draft}=await checkedDraft(client,id,revision);
        const issues=validateConfiguration(active.settings,draft.settings,effective());
        let versionId:string|null=null;
        if(!issues.length){
          const {rows:[existing]}=await client.query<{id:string}>(`SELECT id FROM search_console.configuration_versions
            WHERE draft_id=$1 AND draft_revision=$2`,[id,revision]);
          versionId=existing?.id??randomUUID();
          if(!existing)await client.query(`INSERT INTO search_console.configuration_versions(
            id,kind,settings,base_version,restored_from,draft_id,draft_revision,actor_id,request_id)
            VALUES($1,'validated',$2,$3,$4,$5,$6,$7,$8)`,
          [versionId,draft.settings,active.id,draft.restored_from,id,revision,actor.id,actor.requestId]);
        }
        const validation:Validation={ok:issues.length===0,issues,version_id:versionId};
        await client.query("UPDATE search_console.configuration_state SET validation=$1 WHERE singleton",[validation]);
        return workspace(client);
      });
    },
    discard(id:string,revision:number){
      return transaction(false,async client=>{
        await checkedDraft(client,id,revision);
        await client.query(`UPDATE search_console.configuration_state SET ${clearDraft} WHERE singleton`);
        return workspace(client);
      });
    },
  };
}

/** Called only between attempts. Worker settings are deployment-managed in this version. */
export async function acknowledgeWorkerConfiguration(database:Pick<Pool,"connect">) {
  const client=await database.connect();
  let reusable=false;
  try {
    await client.query(`UPDATE search_console.configuration_activations SET worker_ack_at=clock_timestamp()
      WHERE completed_at IS NULL AND worker_ack_at IS NULL`);
    reusable=true;
  } finally {client.release(!reusable);}
}

export type ConsoleConfigurationRepository=ReturnType<typeof createConsoleConfiguration>;
