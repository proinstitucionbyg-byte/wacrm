import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash, randomUUID } from 'node:crypto';
import{currentSessionInbound}from'./session-inbound-context';
import { currentSessionCommand } from './session-command-context';
import {latestSessionOrigin} from './session-origin';
import {normalizeSessionMedia,isSignedEnrollmentDocument,type SessionMedia} from '../../../scripts/multichannel/whatsapp-session/session-media.mjs';

/** A duplicate may already have its native provider ID. Keep the queue job
 * reference so delivery checks can recognize its confirmed receipt. */
function queuedDeliveryReference(data: unknown): string | null {
  if (!data || typeof data !== 'object') return null;
  const result = data as { message_id?: unknown; job_id?: unknown };
  if (typeof result.message_id !== 'string' || !result.message_id) return null;
  if (result.message_id.startsWith('waweb-job:')) return result.message_id;
  return typeof result.job_id === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(result.job_id)
    ? `waweb-job:${result.job_id}` : null;
}

/** Prevents an unimplemented session channel from silently falling back to
 * the account's Meta Cloud number. The lookup stays dormant until the bridge
 * flag is enabled after its schema migration is applied. */
export async function getSessionOriginLineForConversation(
  db: SupabaseClient,
  conversationId: string,
): Promise<string | null> {
  if (process.env.MULTICHANNEL_WHATSAPP_SESSION_BRIDGE_ENABLED !== 'true') return null;

  const pinned=currentSessionInbound(conversationId);if(pinned)return pinned.lineKey;

  const { data, error } = await db.from('messages')
    .select('id,sender_type,created_at,whatsapp_session_line_key')
    .eq('conversation_id', conversationId)
    .eq('sender_type', 'customer')
    .order('created_at', { ascending: false })
    .order('id', { ascending: false })
    .limit(1)
    .maybeSingle();

  if (error) throw new Error('No se pudo verificar con seguridad el canal de esta conversación.');
  const linked=await db.from('messages').select('id,sender_type,created_at,whatsapp_session_line_key').eq('conversation_id',conversationId).not('whatsapp_session_line_key','is',null).order('created_at',{ascending:false}).order('id',{ascending:false}).limit(1).maybeSingle();
  if(linked.error)throw Error('No se pudo verificar la línea de los envíos anteriores.');
  const origin=latestSessionOrigin([...(data?[data]:[]),...(linked.data?[linked.data]:[])]);
  if(origin)return origin;
  const support=await db.from('conversations').select('whatsapp_support_line_key,whatsapp_support_wait_until').eq('id',conversationId).maybeSingle();
  if(support.error)throw Error('No se pudo verificar la derivación a soporte; no se usará Cloud.');
  if(support.data?.whatsapp_support_wait_until&&!support.data.whatsapp_support_line_key)throw Error('Se está comprobando el origen de Meta antes de responder. La espera inicial es de tres minutos; si ya pasó, revisa la derivación antes de enviar.');
  return support.data?.whatsapp_support_line_key??null;
}

/** Refuse unsupported CRM payloads on a session line instead of using Meta Cloud. */
export async function rejectUnsupportedSessionTransport(
  db: SupabaseClient,
  conversationId: string,
  capability: 'template' | 'media' | 'interactive',
): Promise<void> {
  const lineKey = await getSessionOriginLineForConversation(db, conversationId);
  if (!lineKey) return;
  if (process.env.MULTICHANNEL_WHATSAPP_SESSION_SEND_ENABLED !== 'true') {
    throw new Error(`La conversación pertenece a la sesión ${lineKey}; la salida aún no está habilitada.`);
  }
  throw new Error(`La sesión ${lineKey} todavía no admite mensajes ${capability}; no se enviará por Meta Cloud.`);
}

/** Queue engine text on the originating WhatsApp Web line, never Meta Cloud. */
export async function enqueueSessionTextIfRequired(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; text: string; idempotencyKey?: string;menuOptions?:{id:string;title:string}[];media?:SessionMedia },
): Promise<{ whatsapp_message_id: string } | null> {
  if (process.env.MULTICHANNEL_WHATSAPP_SESSION_BRIDGE_ENABLED !== 'true') return null;
  const pinned=currentSessionInbound(args.conversationId);
  if(pinned&&pinned.accountId!==args.accountId)throw Error('El origen de esta respuesta pertenece a otra cuenta.');
  let sourceQuery=db.from('messages')
    .select('id,message_id,whatsapp_session_line_key')
    .eq('conversation_id', args.conversationId).eq('sender_type', 'customer');
  if(pinned)sourceQuery=sourceQuery.eq('id',pinned.messageRowId).eq('whatsapp_session_line_key',pinned.lineKey);
  const { data: source, error: sourceError } = await sourceQuery
    .order('created_at', { ascending: false }).order('id', { ascending: false }).limit(1).maybeSingle();
  if (sourceError) throw new Error('No se pudo verificar con seguridad el canal de esta conversación.');
  if(pinned&&(!source||source.id!==pinned.messageRowId||source.whatsapp_session_line_key!==pinned.lineKey))throw Error('No se pudo comprobar el origen exacto de la consulta.');
  const lineKey = source?.whatsapp_session_line_key;
  const command = currentSessionCommand(args.conversationId);
  if (command) {
    if (command.accountId !== args.accountId) throw Error('El bloque pertenece a otra cuenta.');
    if (process.env.MULTICHANNEL_WHATSAPP_SESSION_SEND_ENABLED !== 'true') throw Error('La salida de WhatsApp vinculado aún no está habilitada.');
    // A delivered manual opening may have moved this chat to another linked
    // number. Keep that selected outgoing route instead of the old inbound.
    const senderLine = await getSessionOriginLineForConversation(db, args.conversationId);
    if (senderLine) {
      const dedupKey = createHash('sha256').update(args.idempotencyKey ?? command.requestId + '\0' + args.text + '\0' + JSON.stringify(args.media ?? args.menuOptions ?? null)).digest('hex');
      const {data, error} = await db.rpc('enqueue_whatsapp_session_command', {p_account_id: args.accountId, p_conversation_id: args.conversationId, p_line_key: senderLine, p_command_id: command.requestId, p_body: args.text, p_dedup_key: dedupKey, p_media: args.media ?? null, p_options: args.menuOptions ?? null});
      const reference = queuedDeliveryReference(data);
      if (error || !reference) throw Error('No se pudo guardar el bloque seleccionado. Revisa la conexión y sus permisos antes de repetirlo.');
      return {whatsapp_message_id: reference};
    }
  }
  if (!lineKey) {
    const supportLine=await getSessionOriginLineForConversation(db,args.conversationId);
    if(!supportLine)return null;
    if(!source?.message_id)throw Error('No se confirmó la consulta original para soporte.');
    const dedupKey=createHash('sha256').update(args.idempotencyKey??`${source.message_id}\0${args.text}\0${JSON.stringify(args.media??args.menuOptions??null)}`).digest('hex');
    const {data,error}=await db.rpc(args.media?'enqueue_whatsapp_session_media':'enqueue_cloud_support_reply',args.media?{p_account_id:args.accountId,p_conversation_id:args.conversationId,p_line_key:supportLine,p_inbound_provider_message_id:source.message_id,p_body:args.text,p_dedup_key:dedupKey,p_media:args.media,p_cloud_source:true}:{p_account_id:args.accountId,p_conversation_id:args.conversationId,p_line_key:supportLine,p_provider_id:source.message_id,p_body:args.text,p_dedup_key:dedupKey,p_sender_id:null,p_options:args.menuOptions??null});
    const reference=queuedDeliveryReference(data);
    if(error||!reference)throw Error('No se pudo guardar la respuesta por soporte; no se enviará por Cloud.');
    return {whatsapp_message_id:reference};
  }
  if (process.env.MULTICHANNEL_WHATSAPP_SESSION_SEND_ENABLED !== 'true') {
    throw new Error(`La conversación pertenece a la sesión ${lineKey}; la salida aún no está habilitada.`);
  }
  if (typeof args.text !== 'string' || !args.text.trim()) {
    throw new Error('El mensaje de WhatsApp Web no tiene un origen válido.');
  }
  const { data: receipt, error: receiptError } = await db.from('whatsapp_session_inbound_receipts')
    .select('provider_message_id')
    .eq('account_id', args.accountId).eq('line_key', lineKey).eq('message_row_id', source.id).maybeSingle();
  if (receiptError || typeof receipt?.provider_message_id !== 'string') {
    throw new Error('No se pudo comprobar el mensaje entrante de esta sesión.');
  }
  if(pinned&&receipt.provider_message_id!==pinned.providerMessageId)throw Error('El recibo no corresponde a la consulta original.');
  const identity = args.idempotencyKey ?? `${receipt.provider_message_id}\0${args.text}${args.media||args.menuOptions?'\0'+JSON.stringify(args.media??args.menuOptions):''}`;
  const dedupKey = createHash('sha256').update(identity).digest('hex');
  const { data, error } = await db.rpc(args.media?'enqueue_whatsapp_session_media':args.menuOptions?'enqueue_whatsapp_session_text_menu':'enqueue_whatsapp_session_text', {
    p_account_id: args.accountId,
    p_conversation_id: args.conversationId,
    p_line_key: lineKey,
    p_inbound_provider_message_id: receipt.provider_message_id,
    p_body: args.text,
    p_dedup_key: dedupKey,
    ...(args.menuOptions?{p_options:args.menuOptions}:{}),
    ...(args.media?{p_media:args.media}:{}),
  });
  const reference = queuedDeliveryReference(data);
  if (error || !reference) {
    throw new Error('No se pudo encolar la respuesta en su sesión WhatsApp.');
  }
  return { whatsapp_message_id: reference };
}

/** Use the same source receipt and queue for files. Cloud-origin sales retain
 * their current sender; session files can never silently fall back to Cloud. */
export async function enqueueSessionMediaIfRequired(db:SupabaseClient,args:{accountId:string;conversationId:string;mediaType:SessionMedia['kind'];mediaUrl:string;caption?:string;filename?:string;transcript?:string;idempotencyKey?:string}):Promise<{whatsapp_message_id:string}|null>{
 const line=await getSessionOriginLineForConversation(db,args.conversationId);if(!line)return null;
 if(process.env.MULTICHANNEL_WHATSAPP_SESSION_SEND_ENABLED!=='true')throw Error('La salida de archivos por sesión aún no está habilitada.');
 const media=normalizeSessionMedia({kind:args.mediaType,url:args.mediaUrl,...(args.caption?{caption:args.caption}:{}),...(args.filename?{filename:args.filename}:{})});
 const origin=process.env.NEXT_PUBLIC_SUPABASE_URL;
 if(!origin||new URL(media.url).origin!==new URL(origin).origin||(!new URL(media.url).pathname.startsWith('/storage/v1/object/public/')&&!(isSignedEnrollmentDocument(new URL(media.url),media.kind)&&new URL(media.url).pathname.startsWith(`/storage/v1/object/sign/social-media/${args.accountId}/enrollments/`))))throw Error('El archivo requiere el almacenamiento autorizado del CRM; no se enviará por Cloud.');
 const text=(args.caption?.trim()||args.transcript?.trim()||`[${media.kind}]`).slice(0,4000);
 return enqueueSessionTextIfRequired(db,{accountId:args.accountId,conversationId:args.conversationId,text,idempotencyKey:args.idempotencyKey,media});
}

/** Queue a human's Inbox text reply on the exact WhatsApp Web line that
 * received the latest customer message. Manual replies deliberately pause
 * the CRM engines inside the transactional database function. */
export async function enqueueSessionManualText(
  db: SupabaseClient,
  args: { accountId: string; conversationId: string; senderId: string; lineKey: string; text: string; media?: SessionMedia },
): Promise<{ messageId: string; whatsappMessageId: string }> {
  if (process.env.MULTICHANNEL_WHATSAPP_SESSION_SEND_ENABLED !== 'true') {
    throw new Error(`La conversación pertenece a la sesión ${args.lineKey}; la salida aún no está habilitada.`);
  }
  if (!args.text.trim()) throw new Error('Escribe un mensaje antes de enviarlo.');
  const dedupKey = createHash('sha256').update(
    `${args.senderId}\0${args.conversationId}\0${randomUUID()}`,
  ).digest('hex');
  const media=args.media?normalizeSessionMedia(args.media):undefined;
  if(media){
    const origin=process.env.NEXT_PUBLIC_SUPABASE_URL;
    const url=new URL(media.url);
    if(!origin||url.origin!==new URL(origin).origin||!url.pathname.startsWith('/storage/v1/object/public/'))throw Error('El archivo requiere el almacenamiento autorizado del CRM.');
  }
  const { data, error } = await db.rpc(media?'enqueue_whatsapp_session_manual_media':'enqueue_whatsapp_session_manual_text', {
    p_account_id: args.accountId,
    p_conversation_id: args.conversationId,
    p_line_key: args.lineKey,
    p_sender_id: args.senderId,
    p_body: args.text,
    p_dedup_key: dedupKey,
    ...(media?{p_media:media}:{}),
  });
  if (error || typeof data?.message_row_id !== 'string' || typeof data?.message_id !== 'string') {
    throw new Error('No se pudo encolar la respuesta en su sesión WhatsApp.');
  }
  return { messageId: data.message_row_id, whatsappMessageId: data.message_id };
}
