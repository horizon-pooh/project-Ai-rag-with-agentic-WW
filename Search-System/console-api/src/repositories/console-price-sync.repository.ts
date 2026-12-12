import type {Pool,PoolClient} from "pg";

export interface PriceItem {article_id:number;category_id:string;price:string}
export interface PriceChange extends PriceItem {previous_price:string}

export class PriceSyncConflict extends Error {}
export class InvalidPriceItems extends Error {}

type Database=Pick<Pool,"connect">;
type ProductPrice={id:number;category_id:string;price:string};
const candidateSql=`SELECT id,category_id,price::text FROM public.products
  WHERE id=ANY($1::integer[]) AND status='published' AND is_mock AND currency='THB' ORDER BY id`;

// Normalize numeric text without using floating point.
function money(value:string) {
  const match=/^(0|[1-9][0-9]{0,11})(?:\.([0-9]{1,2})0*)?$/.exec(value);
  if(!match)throw new InvalidPriceItems();
  return `${match[1]}.${(match[2]??"").padEnd(2,"0")}`;
}

async function transaction<T>(database:Database,sql:string,work:(client:PoolClient)=>Promise<T>) {
  const client=await database.connect();
  let reusable=false;
  try {
    await client.query(sql);
    const {rows:[identity]}=await client.query<{ok:boolean}>(`SELECT
      current_database()='supabase_db_product' AND current_user='search_price_sync'
      AND session_user=current_user AND NOT (r.rolsuper OR r.rolbypassrls OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication)
      AND NOT EXISTS (SELECT 1 FROM pg_roles AS parent WHERE parent.oid<>r.oid AND pg_has_role(r.oid,parent.oid,'MEMBER'))
      AND NOT has_schema_privilege(r.oid,'public','CREATE')
      AND row_security_active('public.products'::regclass)
      AND NOT has_table_privilege(r.oid,'public.products','DELETE,TRUNCATE,INSERT')
      AND NOT EXISTS (SELECT 1 FROM pg_attribute a WHERE a.attrelid='public.products'::regclass
        AND a.attnum>0 AND NOT a.attisdropped AND (has_column_privilege(r.oid,a.attrelid,a.attnum,'INSERT')
          OR (a.attname<>'price' AND has_column_privilege(r.oid,a.attrelid,a.attnum,'UPDATE')))) AS ok
      FROM pg_roles r WHERE r.rolname=current_user`);
    if(!identity?.ok)throw new Error("Unexpected price-sync database identity");
    const result=await work(client);
    await client.query("COMMIT");
    reusable=true;
    return result;
  } finally {
    // Closing a failed or timed-out connection rolls the transaction back.
    client.release(!reusable);
  }
}

export function createPriceSyncRepository(database:Database) {
  return {
    preview(items:readonly PriceItem[]) {
      const ids=items.map(item=>item.article_id);
      if(new Set(ids).size!==ids.length)throw new InvalidPriceItems();
      return transaction(database,"BEGIN READ ONLY",async client=>{
        const {rows}=await client.query<ProductPrice>(candidateSql,[ids]);
        const byId=new Map(rows.map(row=>[row.id,row]));
        return items.map(item=>{
          const row=byId.get(item.article_id);
          if(!row || row.category_id!==item.category_id)throw new InvalidPriceItems();
          return {...item,previous_price:money(row.price)};
        });
      });
    },
    apply(previewId:string,changes:readonly PriceChange[]) {
      return transaction(database,"BEGIN",async client=>{
        // The unique receipt serializes duplicate confirmations and is only committed with the prices.
        const receipt=await client.query(`INSERT INTO catalog_price_sync.applied_previews(id)
          VALUES($1) ON CONFLICT(id) DO NOTHING`,[previewId]);
        if(receipt.rowCount===0)return {replayed:true};
        const ids=changes.map(row=>row.article_id);
        const {rows}=await client.query<ProductPrice>(`${candidateSql} FOR NO KEY UPDATE`,[ids]);
        const byId=new Map(rows.map(row=>[row.id,row]));
        for(const change of changes){
          const current=byId.get(change.article_id);
          if(!current || current.category_id!==change.category_id || money(current.price)!==change.previous_price)
            throw new PriceSyncConflict();
        }
        const updated=await client.query(`UPDATE public.products p SET price=input.price
          FROM jsonb_to_recordset($1::jsonb) AS input(article_id integer,price numeric)
          WHERE p.id=input.article_id AND p.price IS DISTINCT FROM input.price`,
        [JSON.stringify(changes.map(({article_id,price})=>({article_id,price})))]);
        if(updated.rowCount!==changes.filter(change=>change.price!==change.previous_price).length)throw new PriceSyncConflict();
        return {replayed:false};
      });
    },
  };
}

export type PriceSyncRepository=ReturnType<typeof createPriceSyncRepository>;
