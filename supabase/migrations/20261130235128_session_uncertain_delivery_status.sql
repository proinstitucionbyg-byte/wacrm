begin;
-- Preserve the queue's review state, but stop displaying it as an active send.
do $$declare f record; definition text; found_mapping boolean:=false;begin
 for f in select p.oid from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'whatsapp_session_outbound_step%'
   and p.prosrc ~* 'WHEN[[:space:]]+''needs_review''[[:space:]]+THEN[[:space:]]+''sending'''
 loop
  definition:=pg_get_functiondef(f.oid);
  execute regexp_replace(definition,'WHEN[[:space:]]+''needs_review''[[:space:]]+THEN[[:space:]]+''sending''','WHEN ''needs_review'' THEN ''failed''','gi');
  found_mapping:=true;
 end loop;
 if not found_mapping and not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
  where n.nspname='public' and p.proname like 'whatsapp_session_outbound_step%'
   and p.prosrc ~* 'WHEN[[:space:]]+''needs_review''[[:space:]]+THEN[[:space:]]+''failed''') then
  raise exception 'Session result mapping changed; review before publishing';
 end if;
end $$;

create or replace function public.sync_session_job_delivery_status() returns trigger
language plpgsql security invoker set search_path='' as $$
begin
 if new.status in ('needs_review','failed','cancelled') then
  update public.messages m set status='failed',delivery_error=coalesce(m.delivery_error,
   jsonb_build_object('source','session_outbound_job','reason',new.status,'session_job_id',new.id,
    'title',case when new.status='needs_review' then 'Entrega sin confirmar' else 'Envío detenido' end,
    'message',case when new.status='needs_review' then 'WhatsApp no confirmó el envío. Requiere revisión antes de reenviar.'
     when new.status='cancelled' then 'El envío fue cancelado.' else 'No se pudo completar el envío por la línea vinculada.' end))
  from public.conversations c
  where m.id=new.message_row_id and c.id=m.conversation_id and c.id=new.conversation_id
   and c.account_id=new.account_id and m.status in ('sending','sent');
 elsif new.status in ('accepted','delivered','read') and new.provider_message_id is not null then
  update public.messages m set delivery_error=null from public.conversations c
  where m.id=new.message_row_id and c.id=m.conversation_id and c.id=new.conversation_id
   and c.account_id=new.account_id and m.delivery_error->>'source'='session_outbound_job';
 end if;
 return new;
end $$;
revoke all on function public.sync_session_job_delivery_status() from public,anon,authenticated;
grant execute on function public.sync_session_job_delivery_status() to service_role;
drop trigger if exists session_job_delivery_status on public.whatsapp_session_outbound_jobs;
create trigger session_job_delivery_status after update of status on public.whatsapp_session_outbound_jobs
 for each row when (old.status is distinct from new.status) execute function public.sync_session_job_delivery_status();

-- Repair only the two reported, unconfirmed video attempts. Never resend them.
update public.messages m set status='failed',delivery_error=jsonb_build_object(
 'source','session_outbound_job','reason','needs_review','session_job_id',j.id,
 'title','Entrega sin confirmar','message','WhatsApp no confirmó el envío del video. Requiere revisión antes de reenviar.')
from public.whatsapp_session_outbound_jobs j,public.conversations c
where j.id in ('76371e14-9208-4fc5-8927-f0cad76f8a5e','2c7fdc1b-a1f0-4e30-acb1-5367aef601e7')
 and j.account_id='4d761b3c-4c6c-4986-bcd8-d95f1754fe35' and j.status='needs_review'
 and m.id=j.message_row_id and c.id=m.conversation_id and c.account_id=j.account_id
 and m.status in ('sending','sent');
commit;
