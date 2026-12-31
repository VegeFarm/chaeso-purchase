'use strict';
// Keep one revision per receipt date. The counters and notifications commit
// with the purchase transaction, even if no inventory screen is open.
async function install(q,local){
 await q('CREATE TABLE IF NOT EXISTS cf_inventory_receipt_rev(day TEXT PRIMARY KEY, rev BIGINT NOT NULL)');
 const bump=ref=>`INSERT INTO cf_inventory_receipt_rev(day,rev) VALUES(CAST(${ref}.day AS TEXT),1)
 ON CONFLICT(day) DO UPDATE SET rev=cf_inventory_receipt_rev.rev+1;`;
 const valid=ref=>`${ref}.line_id IS NOT NULL AND ${ref}.quantity>0 AND ${ref}.amount>0`;
 const changed=['day','line_id','quantity','material_id','amount'].map(k=>`OLD.${k} IS DISTINCT FROM NEW.${k}`).join(' OR ');
 // A status change can remove or restore a receipt without rewriting its record.
 // Increment the same day counter even when two changes restore the old total.
 for(const [table,columns,when,match] of [
  ['purchase_slips','cancelled,legacy','OLD.cancelled IS DISTINCT FROM NEW.cancelled OR OLD.legacy IS DISTINCT FROM NEW.legacy','l.slip_id=NEW.id'],
  ['purchase_lines','status',"(OLD.status='입력완료') IS DISTINCT FROM (NEW.status='입력완료')",'l.id=NEW.id']
 ]){
  const name='cf_receipt_status_'+table;
  const refresh=`INSERT INTO cf_inventory_receipt_rev(day,rev)
   SELECT DISTINCT CAST(r.day AS TEXT),1 FROM purchase_records r
   JOIN purchase_lines l ON l.id=r.line_id WHERE ${match} AND r.quantity>0 AND r.amount>0
   ON CONFLICT(day) DO UPDATE SET rev=cf_inventory_receipt_rev.rev+1;`;
  if(local){
   await q(`CREATE TRIGGER IF NOT EXISTS ${name} AFTER UPDATE OF ${columns} ON ${table}
    WHEN (${when}) BEGIN ${refresh} END`);
  }else{
   await q(`CREATE OR REPLACE FUNCTION public.${name}() RETURNS trigger LANGUAGE plpgsql AS $fn$
    BEGIN ${refresh} RETURN NULL; END; $fn$`);
   await q('DROP TRIGGER IF EXISTS '+name+' ON '+table);
   await q(`CREATE TRIGGER ${name} AFTER UPDATE OF ${columns} ON ${table}
    FOR EACH ROW WHEN (${when}) EXECUTE FUNCTION public.${name}()`);
  }
 }
 if(local){
  for(const [op,ref,when] of [['INSERT','NEW',valid('NEW')],['DELETE','OLD',valid('OLD')],
   ['UPDATE','NEW',`(${changed}) AND (${valid('NEW')} OR ${valid('OLD')})`]]){
   await q(`CREATE TRIGGER IF NOT EXISTS cf_receipts_${op} AFTER ${op} ON purchase_records
    WHEN ${when} BEGIN ${bump(ref)} END`);
  }
  await q(`CREATE TRIGGER IF NOT EXISTS cf_receipts_moved AFTER UPDATE ON purchase_records
    WHEN OLD.day<>NEW.day AND ${valid('OLD')} BEGIN ${bump('OLD')} END`);
  return;
 }
 await q(`CREATE OR REPLACE FUNCTION public.cf_receipt_revision() RETURNS trigger LANGUAGE plpgsql AS $fn$
 BEGIN
  IF TG_OP='INSERT' THEN
   IF ${valid('NEW')} THEN ${bump('NEW')} END IF;
  ELSIF TG_OP='DELETE' THEN
   IF ${valid('OLD')} THEN ${bump('OLD')} END IF;
  ELSIF (${changed}) AND (${valid('NEW')} OR ${valid('OLD')}) THEN
   ${bump('NEW')}
   IF OLD.day<>NEW.day AND ${valid('OLD')} THEN ${bump('OLD')} END IF;
  END IF;
  RETURN NULL;
 END; $fn$`);
 await q('DROP TRIGGER IF EXISTS cf_receipt_changed ON purchase_records');
 await q('CREATE TRIGGER cf_receipt_changed AFTER INSERT OR UPDATE OR DELETE ON purchase_records FOR EACH ROW EXECUTE FUNCTION public.cf_receipt_revision()');
 await q(`CREATE OR REPLACE FUNCTION public.cf_inventory_wake() RETURNS trigger LANGUAGE plpgsql AS $fn$
 BEGIN
  PERFORM pg_notify('cf_stock_live','change');
  RETURN NULL;
 END; $fn$`);
 for(const table of ['purchase_records','purchase_lines','purchase_slips','cf_inventory_head']){
  await q('DROP TRIGGER IF EXISTS cf_stock_changed ON '+table);
  await q('CREATE TRIGGER cf_stock_changed AFTER INSERT OR UPDATE OR DELETE ON '+table+' FOR EACH STATEMENT EXECUTE FUNCTION public.cf_inventory_wake()');
 }
}
module.exports=install;
