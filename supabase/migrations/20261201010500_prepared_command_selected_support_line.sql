begin;
CREATE OR REPLACE FUNCTION public.enqueue_whatsapp_session_command(p_account_id uuid, p_conversation_id uuid, p_line_key text, p_command_id uuid, p_body text, p_dedup_key text, p_media jsonb DEFAULT NULL::jsonb, p_options jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_line public.multichannel_whatsapp_session_lines;
  v_conversation public.conversations;
  v_contact public.contacts;
  v_message public.messages;
  v_job public.whatsapp_session_outbound_jobs;
  v_source public.messages;
  v_receipt_id text;
  v_cloud_source_id uuid;
  v_chat_id text;
  p_sender_id uuid;
  v_command public.inbox_command_runs;
  v_tick timestamptz := clock_timestamp();
BEGIN
  SELECT * INTO v_command FROM public.inbox_command_runs WHERE id=p_command_id AND account_id=p_account_id AND conversation_id=p_conversation_id AND status IN ('started','launched');
  IF NOT FOUND OR NOT public.has_member_permission(v_command.actor_id,'inbox','send') THEN RAISE EXCEPTION 'Prepared command is not authorized' USING ERRCODE='42501'; END IF;
  IF NOT EXISTS(SELECT 1 FROM public.automations WHERE id=v_command.automation_id AND account_id=p_account_id AND is_active) THEN RAISE EXCEPTION 'Prepared block is no longer active' USING ERRCODE='42501';END IF;
  p_sender_id:=v_command.actor_id;
  IF p_media IS NOT NULL AND p_options IS NOT NULL THEN RAISE EXCEPTION 'Conflicting payload';END IF;
  IF p_media IS NOT NULL THEN
    IF (jsonb_typeof(p_media)='object' AND p_media-array['kind','url','caption','filename']='{}'::jsonb AND p_media->>'kind' IN ('image','audio','video','document') AND length(p_media->>'url') BETWEEN 1 AND 4096 AND p_media->>'url' ~ '^https://[a-z0-9.-]+/storage/v1/object/public/[^?#]+$' AND (NOT(p_media?'caption') OR (jsonb_typeof(p_media->'caption')='string' AND length(p_media->>'caption')<=4000)) AND (NOT(p_media?'filename') OR (jsonb_typeof(p_media->'filename')='string' AND length(p_media->>'filename')<=200 AND p_media->>'filename' !~ '[\\/[:cntrl:]]'))) IS DISTINCT FROM TRUE THEN RAISE EXCEPTION 'Invalid session media' USING ERRCODE='22023';END IF;
    IF NOT EXISTS(SELECT 1 FROM public.multichannel_whatsapp_session_lines WHERE account_id=p_account_id AND line_key=p_line_key AND supports_media AND support_ready_at>clock_timestamp()-interval '30 seconds') THEN RAISE EXCEPTION 'Media session not ready' USING ERRCODE='42501';END IF;
  END IF;
  IF p_options IS NOT NULL THEN
    IF jsonb_typeof(p_options) IS DISTINCT FROM 'array' THEN RAISE EXCEPTION 'Invalid menu';END IF;
    IF jsonb_array_length(p_options) NOT BETWEEN 1 AND 10 OR EXISTS(SELECT 1 FROM jsonb_array_elements(p_options) AS o(value) WHERE jsonb_typeof(value->'id') IS DISTINCT FROM 'string' OR length(value->>'id') NOT BETWEEN 1 AND 256 OR jsonb_typeof(value->'title') IS DISTINCT FROM 'string' OR length(btrim(value->>'title')) NOT BETWEEN 1 AND 80) OR (SELECT count(DISTINCT value->>'id') FROM jsonb_array_elements(p_options) AS o(value))<>jsonb_array_length(p_options) THEN RAISE EXCEPTION 'Invalid menu';END IF;
  END IF;
  IF p_body IS NULL OR length(btrim(p_body)) NOT BETWEEN 1 AND 4000
     OR p_dedup_key IS NULL OR length(p_dedup_key) NOT BETWEEN 1 AND 200
     OR p_sender_id IS NULL THEN
    RAISE EXCEPTION 'Invalid manual WhatsApp session request' USING ERRCODE='22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    p_account_id::text || ':wa-session-manual:' || p_line_key || ':' || p_dedup_key, 0));
  SELECT * INTO v_job FROM public.whatsapp_session_outbound_jobs j
    WHERE j.account_id=p_account_id AND j.line_key=p_line_key AND j.dedup_key=p_dedup_key;
  IF FOUND THEN
    SELECT m.* INTO v_message FROM public.messages m WHERE m.id=v_job.message_row_id;
    IF v_job.conversation_id<>p_conversation_id OR v_job.sender_id<>p_sender_id OR v_job.body<>btrim(p_body) OR v_job.media IS DISTINCT FROM p_media OR v_message.interactive_payload->'options' IS DISTINCT FROM p_options THEN RAISE EXCEPTION 'Command deduplication conflict' USING ERRCODE='23505';END IF;
    RETURN jsonb_build_object('job_id',v_job.id,'message_id',v_message.message_id,
      'message_row_id',v_message.id,'duplicate',true);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.profiles p WHERE p.user_id=p_sender_id
    AND p.account_id=p_account_id AND p.account_role IN ('owner','admin','agent')) THEN
    RAISE EXCEPTION 'Sender is not an authorized account member' USING ERRCODE='42501';
  END IF;

  SELECT l.* INTO v_line FROM public.multichannel_whatsapp_session_lines l
    JOIN public.multichannel_workers w ON w.id=l.worker_id AND w.account_id=l.account_id
    WHERE l.account_id=p_account_id AND l.line_key=p_line_key AND NOT l.paused AND w.enabled
    FOR SHARE OF l,w;
  IF NOT FOUND THEN RAISE EXCEPTION 'WhatsApp session line is unavailable' USING ERRCODE='42501'; END IF;

  SELECT * INTO v_conversation FROM public.conversations c
    WHERE c.id=p_conversation_id AND c.account_id=p_account_id FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Conversation is unavailable' USING ERRCODE='42501'; END IF;
  SELECT * INTO v_source FROM public.messages m WHERE m.conversation_id=p_conversation_id AND m.sender_type='customer' ORDER BY m.created_at DESC,m.id DESC LIMIT 1;
  IF NOT FOUND THEN RAISE EXCEPTION 'Customer source unavailable' USING ERRCODE='42501';END IF;
  IF v_source.whatsapp_session_line_key=p_line_key THEN
    SELECT r.provider_message_id INTO v_receipt_id FROM public.whatsapp_session_inbound_receipts r WHERE r.account_id=p_account_id AND r.line_key=p_line_key AND r.message_row_id=v_source.id;
    IF v_receipt_id IS NULL THEN RAISE EXCEPTION 'Inbound WhatsApp receipt is unavailable' USING ERRCODE='42501';END IF;
  ELSIF v_conversation.whatsapp_support_line_key=p_line_key AND v_line.support_ready_at>clock_timestamp()-interval '30 seconds' THEN
    v_receipt_id:=v_source.message_id;v_cloud_source_id:=v_source.id;
    IF v_receipt_id IS NULL OR v_line.support_ready_at<clock_timestamp()-interval '30 seconds' THEN RAISE EXCEPTION 'Confirmed support route unavailable' USING ERRCODE='42501';END IF;
  ELSE RAISE EXCEPTION 'Latest customer message is not from this WhatsApp line' USING ERRCODE='42501';END IF;
  SELECT * INTO v_contact FROM public.contacts c
    WHERE c.id=v_conversation.contact_id AND c.account_id=p_account_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Contact is unavailable' USING ERRCODE='42501'; END IF;
  v_chat_id := regexp_replace(coalesce(nullif(v_contact.phone_normalized,''),v_contact.phone,''),'[^0-9]','','g') || '@c.us';
  IF v_chat_id !~ '^[0-9]{7,15}@c\.us$' THEN
    RAISE EXCEPTION 'Contact needs phone review before WhatsApp session send' USING ERRCODE='22023';
  END IF;

  INSERT INTO public.messages(conversation_id,sender_type,sender_id,content_type,content_text,message_id,status,created_at,whatsapp_session_line_key)
    VALUES(p_conversation_id,'agent',p_sender_id,'text',btrim(p_body),'waweb-pending:'||gen_random_uuid()::text,'sending',v_tick,p_line_key)
    RETURNING * INTO v_message;
  INSERT INTO public.whatsapp_session_outbound_jobs(
    account_id,line_key,worker_id,conversation_id,message_row_id,sender_type,sender_id,
    inbound_provider_message_id,chat_id,body,dedup_key,cloud_support_source_id
  ) VALUES (
    p_account_id,p_line_key,v_line.worker_id,p_conversation_id,v_message.id,'agent',p_sender_id,
    v_receipt_id,v_chat_id,btrim(p_body),p_dedup_key,v_cloud_source_id
  ) RETURNING * INTO v_job;
  -- Explicit member-authorized blocks can follow the selected live support line.
  IF v_source.whatsapp_session_line_key IS DISTINCT FROM p_line_key THEN
    UPDATE public.whatsapp_session_outbound_jobs SET manual_initiated=true,
      inbound_provider_message_id='manual:'||v_message.id::text,cloud_support_source_id=NULL WHERE id=v_job.id;
  END IF;
  UPDATE public.messages SET message_id='waweb-job:'||v_job.id::text WHERE id=v_message.id RETURNING * INTO v_message;
  IF p_media IS NOT NULL THEN
    UPDATE public.whatsapp_session_outbound_jobs SET media=p_media WHERE id=v_job.id;
    UPDATE public.messages SET content_type=p_media->>'kind',media_url=p_media->>'url' WHERE id=v_message.id;
  END IF;
  IF p_options IS NOT NULL THEN UPDATE public.messages SET interactive_payload=jsonb_build_object('kind','session_text_menu','command_run_id',p_command_id,'options',p_options,'expires_at',clock_timestamp()+interval '24 hours') WHERE id=v_message.id;END IF;
  UPDATE public.conversations SET last_message_text=btrim(p_body),last_message_at=v_tick,updated_at=v_tick WHERE id=p_conversation_id AND account_id=p_account_id;
  RETURN jsonb_build_object('job_id',v_job.id,'message_id',v_message.message_id,
    'message_row_id',v_message.id,'duplicate',false);
END;
$function$;
commit;
