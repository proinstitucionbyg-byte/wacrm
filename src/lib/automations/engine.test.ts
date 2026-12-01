import { describe, it, expect, beforeEach, vi } from "vitest";

// Shared mock state for the service-role client. Lives in a hoisted block
// so the vi.mock factory below can close over it.
const h = vi.hoisted(() => ({
  state: {
    owned: null as { id: string } | null,
    ownedCustomField: null as { id: string } | null,
    automations: [] as Record<string, unknown>[],
    steps: [] as Record<string, unknown>[],
    stepsByAutomationId: {} as Record<string, Record<string, unknown>[]>,
    logStatus: 'success',
    fromCalls: [] as string[],
    updateCalls: [] as { table: string; filters: [string, string, unknown][] }[],
    upsertCalls: [] as { table: string; payload: unknown }[],
    logAutomationIds: [] as string[],
    latestGreetingAutomationId: null as string | null,
    greetingHistory: [] as { automation_id: string; status: string; created_at?: string }[],
    pendingCancels: 0,
    pendingInserts: [] as Record<string, unknown>[],
    pendingRows: [] as Record<string, unknown>[],
    pendingUpdates: [] as Record<string, unknown>[],
    conversationState: null as Record<string, unknown> | null,
    messageStatus: 'sent' as 'sent' | 'delivered' | 'read' | 'failed',
    newerCustomer: false,
    paymentPending: false,
    claimedPending: null as Record<string,unknown>|null,
    closingCurrent: true,
  },
}));

vi.mock("./admin-client", () => {
  const { state } = h;

  function resolve(ops: {
    table: string;
    type: string;
    payload?: unknown;
    filters: [string, string, unknown][];
  }) {
    const { table, type } = ops;
    if (table === "contacts") {
      if (type === "update") {
        state.updateCalls.push({ table, filters: ops.filters });
        return { data: null, error: null };
      }
      // ownership guard / condition read
      return { data: state.owned, error: null };
    }
    if (table === "custom_fields") {
      // account-scoped ownership lookup for a custom field definition
      return { data: state.ownedCustomField, error: null };
    }
    if (table === "contact_custom_values") {
      if (type === "upsert") {
        state.upsertCalls.push({ table, payload: ops.payload });
        return { data: null, error: null };
      }
      return { data: null, error: null };
    }
    if (table === "automations") return {
      data: ops.filters.some(([operator, key]) => operator === 'eq' && key === 'id')
        ? state.automations.find((automation) => automation.id === ops.filters.find(
            ([operator, key]) => operator === 'eq' && key === 'id',
          )?.[2]) ?? null
        : state.automations,
      error: null,
    };
    if (table === "automation_logs") {
      if (type === "insert") {
        state.logAutomationIds.push((ops.payload as { automation_id: string }).automation_id);
        return { data: { id: `log${state.logAutomationIds.length}` }, error: null };
      }
      if (type === "update") return { data: null, error: null };
      if (ops.filters.some(([operator, key]) => operator === 'in' && key === 'automation_id')) {
        if (state.greetingHistory.length > 0) {
          const statuses = ops.filters.find(([operator, key]) => operator === 'in' && key === 'status')?.[2] as string[] | undefined;
          const exactStatus = ops.filters.find(([operator, key]) => operator === 'eq' && key === 'status')?.[2];
          const since = ops.filters.find(([operator, key]) => operator === 'gte' && key === 'created_at')?.[2] as string | undefined;
          return { data: state.greetingHistory.filter((entry) =>
            (statuses ? statuses.includes(entry.status) : exactStatus === undefined || entry.status === exactStatus)
            && (!since || !entry.created_at || entry.created_at >= since),
          ).slice(0, 1), error: null };
        }
        return { data: state.latestGreetingAutomationId
          ? [{ automation_id: state.latestGreetingAutomationId }] : [], error: null };
      }
      return { data: { steps_executed: [], status: state.logStatus }, error: null };
    }
    if (table === 'messages' && ops.filters.some(([, key]) => key === 'media_url')) return { data: [], error: null };
    if (table === "messages") return { data: ops.filters.some(([operator,key,value]) =>
      operator === 'eq' && key === 'sender_type' && value === 'customer')
      ? (state.newerCustomer ? {id:'newer-customer'} : null) : { status: state.messageStatus }, error: null };
    if (table === "conversations") return { data: state.conversationState, error: null };
    if (table === 'payment_reviews') return { data: state.paymentPending ? { id: 'receipt' } : null, error: null };
    if (table === "automation_steps") {
      const automationId = ops.filters.find(
        ([operator, key]) => operator === 'eq' && key === 'automation_id',
      )?.[2];
      const startPosition = ops.filters.find(
        ([operator, key]) => operator === 'gte' && key === 'position',
      )?.[2] as number | undefined;
      const endPosition = ops.filters.find(
        ([operator, key]) => operator === 'lte' && key === 'position',
      )?.[2] as number | undefined;
      const positions = ops.filters.find(
        ([operator, key]) => operator === 'in' && key === 'position',
      )?.[2] as number[] | undefined;
      const candidate = typeof automationId === 'string'
        ? state.stepsByAutomationId[automationId] ?? state.steps : state.steps;
      return {
        data: candidate.filter(step => (startPosition === undefined || Number(step.position) >= startPosition)
          && (endPosition === undefined || Number(step.position) <= endPosition)
          && (!positions || positions.includes(Number(step.position)))),
        error: null,
      };
    }
    if (table === "automation_pending_executions" && type === "insert") {
      state.pendingInserts.push(ops.payload as Record<string, unknown>);
      return { data: null, error: null };
    }
    if (table === "automation_pending_executions" && type === "update") {
      state.pendingUpdates.push(ops.payload as Record<string, unknown>);
      state.pendingCancels++;
      const id=ops.filters.find(([, key]) => key === 'id')?.[2];
      return { data: ['running','pending'].includes((ops.payload as { status?: string })?.status ?? '')
        ? {...(state.claimedPending??state.pendingRows.find(row=>row.id===id)??{}),id,...(ops.payload as object)} : null, error: null };
    }
    if (table === "automation_pending_executions") {
      const byId = ops.filters.find(([operator,key]) => operator === 'eq' && key === 'id')?.[2];
      if (byId) return { data: state.pendingRows.find(row => row.id === byId) ?? null, error: null };
      if (ops.filters.some(([operator,key]) => operator === 'neq' && key === 'id'))
        return { data: state.pendingRows.filter(row => (row.status === 'pending' || row.status === 'running')
          && row.id !== ops.filters.find(([operator,key]) => operator === 'neq' && key === 'id')?.[2]),error:null };
      return { data: state.pendingRows, error: null };
    }
    return { data: null, error: null };
  }

  function builder(table: string) {
    const ops = {
      table,
      type: "select",
      payload: undefined as unknown,
      filters: [] as [string, string, unknown][],
    };
    const b: Record<string, unknown> = {
      select: () => b,
      insert: (p: unknown) => ((ops.type = "insert"), (ops.payload = p), b),
      update: (p: unknown) => ((ops.type = "update"), (ops.payload = p), b),
      delete: () => ((ops.type = "delete"), b),
      upsert: (p: unknown) => ((ops.type = "upsert"), (ops.payload = p), b),
      eq: (k: string, v: unknown) => (ops.filters.push(["eq", k, v]), b),
      in: (k: string, v: unknown) => (ops.filters.push(["in", k, v]), b),
      gte: (k: string, v: unknown) => (ops.filters.push(['gte', k, v]), b),
      gt: (k: string, v: unknown) => (ops.filters.push(['gt', k, v]), b),
      lte: (k: string, v: unknown) => (ops.filters.push(['lte', k, v]), b),
      neq: (k: string, v: unknown) => (ops.filters.push(['neq', k, v]), b),
      is: () => b,
      contains: () => b,
      order: () => b,
      limit: () => b,
      single: () => Promise.resolve(resolve(ops)),
      maybeSingle: () => Promise.resolve(resolve(ops)),
      then: (onF: (v: unknown) => unknown, onR?: (e: unknown) => unknown) =>
        Promise.resolve(resolve(ops)).then(onF, onR),
    };
    return b;
  }

  return {
    supabaseAdmin: () => ({
      from: (t: string) => {
        state.fromCalls.push(t);
        return builder(t);
      },
      rpc: (name:string) => Promise.resolve({ error: null, ...(name==='sales_window_followup_is_current'?{data:h.state.closingCurrent}:{}) }),
    }),
  };
});

vi.mock("./meta-send", () => ({
  engineSendText: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
  engineSendTemplate: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
  engineSendInteractive: vi.fn(async () => ({ whatsapp_message_id: "m1" })),
  engineSendMedia: vi.fn(async () => ({ whatsapp_message_id: "wamid.image" })),
}));

import { resumeDeliveredMessage, resumePendingExecution, runAutomationById, runAutomationsForTrigger, triggerMatches } from "./engine";
import { engineSendInteractive, engineSendMedia, engineSendText } from './meta-send';
import { INITIAL_GREETING_ID, RETURN_GREETING_ID } from './greeting-continuity';
import type { Automation } from "@/types";
import { COMMERCIAL_CADENCE_VERSION, type CommercialCadence } from './commercial-cadence';

const ACCOUNT = "acct-1";

describe('versioned commercial cadence integration', () => {
  const policy: CommercialCadence = { version: COMMERCIAL_CADENCE_VERSION, steps: [
    { id: 'intro' }, { id: 'later-wait', config: { amount: 20, unit: 'minutes' } }, { id: 'followup' },
  ] };
  function setup() {
    h.state.owned = { id: 'c1' };
    h.state.automations = [{ ...automationWithUpdateStep(), name: 'COURSE', trigger_config: { commercial_cadence: policy } }];
    h.state.steps = [
      { id: 'intro', automation_id: 'a1', parent_step_id: null, position: 0, step_type: 'send_message', step_config: { text: 'intro' } },
      { id: 'removed', automation_id: 'a1', parent_step_id: null, position: 1, step_type: 'send_message', step_config: { text: 'optional material' } },
      { id: 'later-wait', automation_id: 'a1', parent_step_id: null, position: 2, step_type: 'wait', step_config: { amount: 10, unit: 'minutes' } },
      { id: 'followup', automation_id: 'a1', parent_step_id: null, position: 3, step_type: 'send_message', step_config: { text: 'followup' } },
    ];
  }
  const pending = () => ({ id: 'p1', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1', contact_id: 'c1', log_id: 'log1',
    parent_step_id: null, branch: null, next_step_position: 1, context: { conversation_id: 'chat' } });
  it('stops the closing continuation when a reply/payment/area change invalidates its reservation',async()=>{
    setup();h.state.closingCurrent=false;
    await resumePendingExecution({...pending(),context:{conversation_id:'chat',sales_window_followup_id:'reservation'}});
    expect(engineSendText).not.toHaveBeenCalled();
    h.state.closingCurrent=true;
  });
  it('pins a new automatic run, skips unsolicited material, and keeps the original next position', async () => {
    setup();
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(engineSendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'intro' }));
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({ next_step_position: 3,
      context: expect.objectContaining({ commercial_cadences: { a1: policy } }) }));
  });
  it('does not adopt the new cadence when resuming an old wait', async () => {
    setup();
    await resumePendingExecution(pending());
    expect(engineSendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ text: 'optional material' }));
  });
  it('does not filter an explicit manual course request', async () => {
    setup();
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat', manualAgentId: 'agent' });
    expect(h.state.pendingInserts[0]?.context).not.toHaveProperty('commercial_cadences');
  });
  it('does not send a new course sequence when a payment is already pending', async () => {
    setup(); h.state.paymentPending = true;
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(engineSendText).not.toHaveBeenCalled(); expect(h.state.pendingInserts).toHaveLength(0);
  });
  it('uses the pinned old configuration rather than new live edits', async () => {
    setup();
    await resumePendingExecution({ ...pending(), context: { conversation_id: 'chat', commercial_cadences: { a1: policy },
      commercial_started_at: { a1: '2026-10-25T10:00:00Z' } } });
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({ next_step_position: 3 }));
  });
})

describe('Minedu saved-course integration',()=>{
 it('marks its ten-minute wait for returning to the saved course',async()=>{
  h.state.owned={id:'c1'}
  h.state.automations=[{...automationWithUpdateStep(),name:'MINEDU',trigger_type:'keyword_match',trigger_config:{keywords:['minedu'],match_type:'contains',course_detour:true}}]
  h.state.steps=[{id:'wait',automation_id:'a1',position:4,parent_step_id:null,step_type:'wait',step_config:{amount:10,unit:'minutes',resume_previous_course:true}}]
  await runAutomationsForTrigger({accountId:ACCOUNT,contactId:'c1',triggerType:'keyword_match',context:{conversation_id:'chat',message_text:'¿Tienen Minedu?'}})
  expect(h.state.pendingInserts).toHaveLength(1)
  expect(h.state.pendingInserts[0]).toMatchObject({next_step_position:5,context:{course_detour_resume:true}})
 })
 it('defers a Minedu response if a course send is still running',async()=>{
  h.state.owned={id:'c1'}
  h.state.automations=[{...automationWithUpdateStep(),name:'MINEDU',trigger_type:'keyword_match',trigger_config:{keywords:['minedu'],match_type:'contains',course_detour:true}},
   {...automationWithUpdateStep(),id:'course',name:'NUTRICION 19.90',trigger_type:'keyword_match',trigger_config:{keywords:['nutri'],match_type:'exact'}}]
  h.state.pendingRows=[{id:'busy',automation_id:'course',status:'running',context:{conversation_id:'chat'}}]
  await runAutomationsForTrigger({accountId:ACCOUNT,contactId:'c1',triggerType:'keyword_match',context:{conversation_id:'chat',message_text:'minedu'}})
  expect(h.state.pendingInserts).toHaveLength(1)
  expect(h.state.pendingInserts[0]).toMatchObject({next_step_position:0,context:{course_detour_capture:true}})
  expect(engineSendMedia).not.toHaveBeenCalled();expect(h.state.pendingCancels).toBe(0)
 })
 it('a continue button without a saved position asks for clarification instead of guessing',async()=>{
  h.state.owned={id:'c1'}
  h.state.automations=[{...automationWithUpdateStep(),name:'Continuar',trigger_type:'keyword_match',trigger_config:{keywords:['▶️ Continuar curso'],match_type:'exact',course_continue:true}}]
  await runAutomationsForTrigger({accountId:ACCOUNT,contactId:'c1',triggerType:'keyword_match',context:{conversation_id:'chat',message_text:'▶️ Continuar curso'}})
  expect(engineSendText).toHaveBeenCalledWith(expect.objectContaining({text:expect.stringContaining('qué información deseas revisar')}))
  expect(h.state.pendingInserts).toHaveLength(0)
 })
})

describe('indefinite conversation pause', () => {
  it('executes an adviser-requested block immediately without reactivating the paused bot', async () => {
    h.state.owned = { id: 'c1' };
    h.state.conversationState = { automation_enabled: false, last_human_message_at: new Date().toISOString() };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [{ id: 'send', automation_id: 'a1', position: 0, parent_step_id: null, step_type: 'send_message', step_config: { text: 'Respuesta solicitada' } }];
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat', manualAgentId: 'agent' });
    expect(engineSendText).toHaveBeenCalled();
    expect(h.state.pendingInserts).not.toContainEqual(expect.objectContaining({status:'paused'}));
    expect(h.state.conversationState.automation_enabled).toBe(false);
  });
  it('holds a new automatic block at its current step while automation is disabled', async () => {
    h.state.owned = { id: 'c1' };
    h.state.conversationState = { automation_enabled: false, last_human_message_at: null };
    h.state.automations = [{ ...automationWithUpdateStep(), trigger_type: 'keyword_match', trigger_config: { keywords: ['start'], match_type: 'exact' } }];
    h.state.steps = [{ id: 'send', automation_id: 'a1', position: 0, parent_step_id: null, step_type: 'send_message', step_config: { text: 'must wait' } }];
    await runAutomationsForTrigger({ accountId: ACCOUNT, contactId: 'c1', triggerType: 'keyword_match', context: { conversation_id: 'chat', message_text: 'start' } });
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({
      status: 'paused', next_step_position: 0,
      context: expect.objectContaining({ conversation_id: 'chat' }),
    }));
  });
});

beforeEach(() => {
  vi.clearAllMocks();
  h.state.owned = null;
  h.state.ownedCustomField = null;
  h.state.automations = [];
  h.state.steps = [];
  h.state.stepsByAutomationId = {};
  h.state.logStatus = 'success';
  h.state.fromCalls = [];
  h.state.updateCalls = [];
  h.state.upsertCalls = [];
  h.state.logAutomationIds = [];
  h.state.latestGreetingAutomationId = null;
  h.state.greetingHistory = [];
  h.state.pendingCancels = 0;
  h.state.pendingInserts = [];
  h.state.pendingRows = [];
  h.state.pendingUpdates = [];
  h.state.conversationState = {automation_enabled:true,last_human_message_at:null};
  h.state.messageStatus = 'sent';
  h.state.newerCustomer = false;
  h.state.paymentPending = false;
  h.state.claimedPending = null;
});

describe('WhatsApp delivery order', () => {
  it('uses the updated claimed position if an editor inserted a block after the delivery lookup',async()=>{
    h.state.automations=[automationWithUpdateStep()]
    h.state.messageStatus='delivered'
    const stale={id:'pending',automation_id:'a1',account_id:ACCOUNT,user_id:'u1',contact_id:'c1',log_id:'log1',
      parent_step_id:null,branch:null,status:'pending',next_step_position:1,
      context:{conversation_id:'chat',await_delivery_only:true,await_delivery_message_id:'wamid.old'}}
    h.state.pendingRows=[stale]
    h.state.claimedPending={...stale,next_step_position:2}
    h.state.steps=[{id:'new',automation_id:'a1',parent_step_id:null,position:1,step_type:'send_message',step_config:{text:'inserted'}},
      {id:'original',automation_id:'a1',parent_step_id:null,position:2,step_type:'send_message',step_config:{text:'same next block'}}]
    await resumeDeliveredMessage('wamid.old','chat',ACCOUNT)
    expect(engineSendText).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({text:'same next block'}))
  })
  it('carries the saved course through an exact payment-button response', async () => {
    h.state.owned = {id:'c1'}
    h.state.automations = [{...automationWithUpdateStep(),id:'process',name:'🕒 Estoy en proceso',
      trigger_type:'keyword_match',trigger_config:{keywords:['🕒 Estoy en proceso'],match_type:'exact',payment_followup:true}}]
    h.state.pendingRows = [{id:'payment-wait',automation_id:'payment',status:'pending',
      context:{conversation_id:'chat',payment_activation_at:'2026-10-19T01:00:00Z',payment_resume_pending_id:'saved-course'}}]
    h.state.stepsByAutomationId.process = [{id:'wait',automation_id:'process',step_type:'wait',position:1,
      parent_step_id:null,step_config:{unit:'minutes',amount:90}}]
    await runAutomationsForTrigger({accountId:ACCOUNT,triggerType:'keyword_match',contactId:'c1',
      context:{conversation_id:'chat',message_text:'🕒 Estoy en proceso',inbound_at:'2026-10-19T02:00:00Z'}})
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({automation_id:'process',
      context:expect.objectContaining({payment_resume_pending_id:'saved-course',payment_activation_at:'2026-10-19T02:00:00Z'})}))
  })
  it('cancels the process-button wait when a newer customer message exists', async () => {
    h.state.automations = [{...automationWithUpdateStep(),id:'process',name:'🕒 Estoy en proceso',trigger_config:{payment_followup:true}}]
    h.state.conversationState = {automation_enabled:true,last_human_message_at:null}
    h.state.newerCustomer = true
    await resumePendingExecution({id:'process-wait',automation_id:'process',account_id:ACCOUNT,user_id:'u1',
      contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,next_step_position:2,
      context:{conversation_id:'chat',payment_activation_at:'2026-10-19T02:00:00Z'}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'cancelled'}))
    expect(h.state.logAutomationIds).toEqual([])
  })
  it('restores the course while the parent awaits the linked payment block', async () => {
    h.state.automations = [{...automationWithUpdateStep(),id:'payment',name:'YAPE O PLIN'},
      {...automationWithUpdateStep(),id:'course',name:'RECURSOS 19.90'}]
    h.state.conversationState = {automation_enabled:true,last_human_message_at:null}
    h.state.pendingRows = [{id:'saved-course',automation_id:'course',status:'cancelled',context:{conversation_id:'chat'}},
      {id:'parent-wait',status:'pending',context:{await_child_log_id:'child-log'}}]
    await resumePendingExecution({id:'child-final',automation_id:'payment',account_id:ACCOUNT,user_id:'u1',
      contact_id:'c1',log_id:'child-log',parent_step_id:null,branch:null,next_step_position:9,
      context:{conversation_id:'chat',payment_activation_at:'2026-10-19T02:00:00Z',
        payment_resume_pending_id:'saved-course',payment_resume_previous:true}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'pending',run_at:expect.any(String)}))
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'done'}))
  })
  it('finishes the payment sequence when its final wait has no saved course or later block', async () => {
    h.state.automations = [{...automationWithUpdateStep(),id:'payment',name:'YAPE O PLIN'}]
    h.state.conversationState = {automation_enabled:true,last_human_message_at:null}
    h.state.stepsByAutomationId.payment = Array.from({length:9},(_,position)=>({
      id:`payment-${position}`,automation_id:'payment',parent_step_id:null,branch:null,position,
      step_type:position===8?'wait':'send_message',step_config:{},
    }))
    await resumePendingExecution({id:'payment-final',automation_id:'payment',account_id:ACCOUNT,user_id:'u1',
      contact_id:'c1',log_id:'payment-log',parent_step_id:null,branch:null,next_step_position:9,
      context:{conversation_id:'chat',payment_activation_at:new Date().toISOString(),payment_resume_previous:true}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'done'}))
    expect(h.state.logAutomationIds).toEqual([])
  })
  it('keeps the exact interrupted course wait when starting the payment flow', async () => {
    h.state.owned = {id:'c1'}
    h.state.automations = [
      {...automationWithUpdateStep(),id:'payment',name:'YAPE O PLIN',trigger_type:'keyword_match',
        trigger_config:{keywords:['Activar promoción']}},
      {...automationWithUpdateStep(),id:'course',name:'FARMACIA A 19.90',trigger_type:'tag_added'},
    ]
    h.state.pendingRows = [{id:'prior-course',automation_id:'course',status:'pending',
      context:{conversation_id:'chat'}}]
    h.state.stepsByAutomationId.payment = [{id:'payment-wait',automation_id:'payment',
      step_type:'wait',position:0,parent_step_id:null,step_config:{unit:'minutes',amount:15}}]
    await runAutomationsForTrigger({accountId:ACCOUNT,triggerType:'keyword_match',contactId:'c1',
      context:{conversation_id:'chat',message_text:'Activar promoción',inbound_at:'2026-10-18T16:00:00Z'}})
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({
      automation_id:'payment',context:expect.objectContaining({payment_resume_pending_id:'prior-course',
        payment_activation_at:'2026-10-18T16:00:00Z'})}))
  })
  it('cancels a scheduled payment reminder when the student has replied', async () => {
    h.state.automations = [{...automationWithUpdateStep(), id:'payment', name:'YAPE O PLIN'}]
    h.state.conversationState = {automation_enabled:true,last_human_message_at:null}
    h.state.newerCustomer = true
    await resumePendingExecution({id:'payment-wait',automation_id:'payment',account_id:ACCOUNT,
      user_id:'u1',contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,
      next_step_position:3,context:{conversation_id:'chat',payment_activation_at:'2026-10-18T16:00:00Z'}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'cancelled'}))
    expect(engineSendInteractive).not.toHaveBeenCalled()
  })
  it('restores only the saved course position after the final unanswered payment wait', async () => {
    h.state.automations = [
      {...automationWithUpdateStep(), id:'payment', name:'YAPE O PLIN'},
      {...automationWithUpdateStep(), id:'course', name:'FARMACIA A 19.90'},
    ]
    h.state.pendingRows = [{id:'prior-course',automation_id:'course',status:'cancelled',
      context:{conversation_id:'chat'}}]
    h.state.conversationState = {automation_enabled:true,last_human_message_at:null}
    await resumePendingExecution({id:'payment-final',automation_id:'payment',account_id:ACCOUNT,
      user_id:'u1',contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,
      next_step_position:7,context:{conversation_id:'chat',payment_activation_at:'2026-10-18T16:00:00Z',
        payment_resume_pending_id:'prior-course',payment_resume_previous:true}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'pending',run_at:expect.any(String)}))
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'done'}))
    expect(engineSendInteractive).not.toHaveBeenCalled()
  })
  it.each(['Sí', 'Ok', 'Gracias', '¿Cuál es el horario?'])('returns to the exact course after %s without repeating payment messages', async () => {
    h.state.automations = [
      {...automationWithUpdateStep(), id:'payment', name:'YAPE O PLIN'},
      {...automationWithUpdateStep(), id:'course', name:'NUTRICION 19.90'},
    ]
    h.state.pendingRows = [{id:'saved',automation_id:'course',status:'cancelled',context:{conversation_id:'chat'}}]
    h.state.newerCustomer = true
    await resumePendingExecution({id:'reminder',automation_id:'payment',account_id:ACCOUNT,
      user_id:'u1',contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,next_step_position:3,
      context:{conversation_id:'chat',payment_activation_at:'2026-10-18T16:00:00Z',payment_resume_pending_id:'saved'}})
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'pending',run_at:expect.any(String)}))
    expect(h.state.pendingUpdates).toContainEqual({status:'done'})
    expect(engineSendInteractive).not.toHaveBeenCalled()
    expect(engineSendMedia).not.toHaveBeenCalled()
    expect(h.state.pendingInserts).toHaveLength(0)
  })
  it.each(['payment', 'other course', 'different chat', 'inactive course', 'human', 'disabled'])('does not restore over %s', async (reason) => {
    h.state.automations = [
      {...automationWithUpdateStep(), id:'payment', name:'YAPE O PLIN'},
      {...automationWithUpdateStep(), id:'course', name:'NUTRICION 19.90'},
    ]
    h.state.pendingRows = [{id:'saved',automation_id:'course',status:'cancelled',context:{conversation_id:reason==='different chat'?'other':'chat'}}]
    h.state.newerCustomer = true
    if(reason==='payment') h.state.paymentPending = true
    if(reason==='other course') h.state.pendingRows.push({id:'other',status:'pending',context:{conversation_id:'chat'}})
    if(reason==='inactive course') h.state.automations[1].is_active = false
    if(reason==='human') h.state.conversationState!.last_human_message_at = new Date().toISOString()
    if(reason==='disabled') h.state.conversationState!.automation_enabled = false
    await resumePendingExecution({id:'reminder',automation_id:'payment',account_id:ACCOUNT,
      user_id:'u1',contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,next_step_position:3,
      context:{conversation_id:'chat',payment_activation_at:'2026-10-18T16:00:00Z',payment_resume_pending_id:'saved'}})
    expect(h.state.pendingUpdates.some(row=>row.status==='pending')).toBe(false)
    expect(engineSendInteractive).not.toHaveBeenCalled()
  })
  it('keeps the exact pending position when an adviser is still active', async () => {
    h.state.automations = [automationWithUpdateStep()];
    const humanAt = Date.now() - 2 * 60_000;
    h.state.conversationState = {automation_enabled:true,last_human_message_at:new Date(humanAt).toISOString()};
    await resumePendingExecution({id:'pending',automation_id:'a1',account_id:ACCOUNT,user_id:'u1',contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,next_step_position:48,context:{conversation_id:'chat'}});
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'pending',run_at:expect.any(String)}));
    expect(Date.parse(String(h.state.pendingUpdates.at(-1)?.run_at))).toBeGreaterThanOrEqual(humanAt + 5 * 60_000);
    expect(h.state.pendingUpdates.some(update => update.status === 'cancelled')).toBe(false);
    expect(h.state.logAutomationIds).toEqual([]);
    expect(engineSendInteractive).not.toHaveBeenCalled();
  });
  it('pauses a parked block when the conversation automation is disabled', async () => {
    h.state.automations = [automationWithUpdateStep()];
    h.state.conversationState = {automation_enabled:false,last_human_message_at:null};
    await resumePendingExecution({id:'disabled-wait',automation_id:'a1',account_id:ACCOUNT,user_id:'u1',
      contact_id:'c1',log_id:'log1',parent_step_id:null,branch:null,next_step_position:48,
      context:{conversation_id:'chat'}});
    expect(h.state.pendingUpdates).toContainEqual(expect.objectContaining({status:'paused'}));
    expect(h.state.pendingUpdates.some(update => update.status === 'pending')).toBe(false);
    expect(engineSendInteractive).not.toHaveBeenCalled();
  });
  it('keeps the first unsent position paused when automation is disabled', async () => {
    h.state.owned = {id:'c1'};
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [{id:'first',automation_id:'a1',step_type:'send_message',position:7,
      parent_step_id:null,step_config:{text:'Información del curso'}}];
    h.state.conversationState = {automation_enabled:false,last_human_message_at:null};
    await runAutomationById({accountId:ACCOUNT,automationId:'a1',contactId:'c1',conversationId:'chat'});
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({
      next_step_position:7,status:'paused',context:expect.objectContaining({message_text:'',conversation_id:'chat'}),
    }));
  });
  it('defers a newly started block at its first unsent step during adviser attention', async () => {
    h.state.owned = {id:'c1'};
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [{id:'first',automation_id:'a1',step_type:'send_message',position:1,
      parent_step_id:null,step_config:{text:'Información del curso'}}];
    h.state.conversationState = {automation_enabled:true,last_human_message_at:new Date().toISOString()};
    await runAutomationById({accountId:ACCOUNT,automationId:'a1',contactId:'c1',conversationId:'chat'});
    expect(engineSendText).not.toHaveBeenCalled();
    expect(h.state.pendingInserts).toContainEqual(expect.objectContaining({next_step_position:1,status:'pending'}));
  });
  it('resumes the next block immediately when Meta confirms delivery', async () => {
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [
      { id: 'buttons', automation_id: 'a1', step_type: 'send_buttons', position: 1,
        parent_step_id: null, step_config: { kind: 'buttons', body: 'Continua', buttons: [{ id: 'one', title: 'Seguir' }] } },
    ];
    h.state.messageStatus = 'delivered';
    h.state.pendingRows = [{
      id: 'pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 1, context: { conversation_id: 'chat', await_delivery_message_id: 'wamid.text', await_delivery_only: true },
    }];
    await resumeDeliveredMessage('wamid.text', 'chat', ACCOUNT);
    expect(engineSendInteractive).toHaveBeenCalledTimes(1);
  });

  it('does not restart a keyword sequence while its delivery is pending', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [{ ...automationWithUpdateStep(), trigger_type: 'keyword_match',
      trigger_config: { keywords: ['matricularme'] } }];
    h.state.pendingRows = [{ context: { conversation_id: 'chat', await_delivery_message_id: 'wamid.text', await_delivery_only: true } }];
    const matched = await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match',
      contactId: 'c1', context: { conversation_id: 'chat', message_text: 'Cómo matricularme' } });
    expect(matched).toBe(true);
    expect(h.state.logAutomationIds).toHaveLength(0);
    expect(h.state.pendingCancels).toBe(0);
  });
  it('does not restart the same button route while it is waiting for its linked child', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [{ ...automationWithUpdateStep(), trigger_type: 'keyword_match',
      trigger_config: { keywords: ['Crecer en Farma', 'Negocio Farmacia'], match_type: 'exact' } }];
    h.state.pendingRows = [{ context: { conversation_id: 'chat', await_child_log_id: 'child-log' } }];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Crecer en Farma', interactive_reply_id: 'btn_1', conversation_id: 'chat' } });
    expect(h.state.logAutomationIds).toEqual([]);
    expect(h.state.pendingCancels).toBe(0);
    expect(engineSendMedia).not.toHaveBeenCalled();
  });

  it('does not send a later block until Meta confirms the prior image was delivered', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [
      { id: 'image', automation_id: 'a1', step_type: 'send_media', position: 0,
        parent_step_id: null, step_config: { media_type: 'image', url: 'https://example.org/image.png' } },
      { id: 'buttons', automation_id: 'a1', step_type: 'send_buttons', position: 1,
        parent_step_id: null, step_config: { kind: 'buttons', body: 'Continua', buttons: [{ id: 'one', title: 'Seguir' }] } },
    ];

    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(engineSendMedia).toHaveBeenCalledTimes(1);
    expect(engineSendInteractive).not.toHaveBeenCalled();
    expect(h.state.pendingInserts).toHaveLength(1);
    expect(h.state.pendingInserts[0]).toEqual(expect.objectContaining({
      next_step_position: 1,
      context: expect.objectContaining({ await_delivery_message_id: 'wamid.image' }),
    }));

    const pending = {
      id: 'pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 1, context: h.state.pendingInserts[0].context as { conversation_id: string },
    };
    await resumePendingExecution(pending);
    expect(engineSendInteractive).not.toHaveBeenCalled();

    h.state.messageStatus = 'delivered';
    await resumePendingExecution(pending);
    expect(engineSendInteractive).toHaveBeenCalledTimes(1);
  });

  it('continues after media spacing when a delivered webhook is missing', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [
      { id: 'image', automation_id: 'a1', step_type: 'send_media', position: 0,
        parent_step_id: null, step_config: { media_type: 'image', url: 'https://example.org/image.png' } },
      { id: 'buttons', automation_id: 'a1', step_type: 'send_buttons', position: 1,
        parent_step_id: null, step_config: { kind: 'buttons', body: 'Continua', buttons: [{ id: 'one', title: 'Seguir' }] } },
    ];
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    const context = { ...h.state.pendingInserts[0].context as Record<string, unknown>, conversation_id: 'chat',
      await_delivery_started_at: new Date(Date.now() - 120_000).toISOString() };
    await resumePendingExecution({
      id: 'pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 1, context,
    });
    expect(engineSendInteractive).toHaveBeenCalledTimes(1);
  });

  it('keeps the configured wait and holds its next block while delivery is unconfirmed', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [
      { id: 'image', automation_id: 'a1', step_type: 'send_media', position: 0,
        parent_step_id: null, step_config: { media_type: 'image', url: 'https://example.org/image.png' } },
      { id: 'wait', automation_id: 'a1', step_type: 'wait', position: 1,
        parent_step_id: null, step_config: { amount: 1, unit: 'minutes' } },
      { id: 'buttons', automation_id: 'a1', step_type: 'send_buttons', position: 2,
        parent_step_id: null, step_config: { kind: 'buttons', body: 'Continua', buttons: [{ id: 'one', title: 'Seguir' }] } },
    ];
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.pendingInserts).toHaveLength(1);
    expect(h.state.pendingInserts[0]).toEqual(expect.objectContaining({ next_step_position: 2 }));
    const pending = {
      id: 'pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 2, context: h.state.pendingInserts[0].context as { conversation_id: string },
    };
    expect((pending.context as { await_delivery_only?: boolean }).await_delivery_only).not.toBe(true);
    h.state.pendingRows = [pending];
    h.state.messageStatus = 'delivered';
    await resumeDeliveredMessage('wamid.image', 'chat', ACCOUNT);
    expect(engineSendInteractive).not.toHaveBeenCalled();
    h.state.messageStatus = 'sent';
    await resumePendingExecution(pending);
    expect(engineSendInteractive).not.toHaveBeenCalled();
    h.state.messageStatus = 'delivered';
    await resumePendingExecution(pending);
    expect(engineSendInteractive).toHaveBeenCalledTimes(1);
  });
});

describe('confirmed complete delivery', () => {
  it.each(['partial', 'failed'])('does not confirm %s as complete', async (status) => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.logStatus = status;
    expect(await runAutomationById({
      accountId: ACCOUNT, automationId: 'a1', contactId: 'c1',
      conversationId: 'chat', sequenceId: 'welcome', requireComplete: true,
    })).toBe(false);
  });
  it('confirms a successful block', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    expect(await runAutomationById({
      accountId: ACCOUNT, automationId: 'a1', contactId: 'c1',
      conversationId: 'chat', sequenceId: 'welcome', requireComplete: true,
    })).toBe(true);
  });
  it('preserves existing partial launch behavior without the strict option', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.logStatus = 'partial';
    expect(await runAutomationById({
      accountId: ACCOUNT, automationId: 'a1', contactId: 'c1',
      conversationId: 'chat', sequenceId: 'welcome',
    })).toBe(true);
  });
  it('does not report a failed automation as launched to the idle follow-up', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.logStatus = 'failed';
    expect(await runAutomationById({
      accountId: ACCOUNT, automationId: 'a1', contactId: 'c1',
      conversationId: 'chat',
    })).toBe(false);
  });
});

describe('run_automation chaining', () => {
  it('runs only A3 through A5 and then continues the parent', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep(), { ...automationWithUpdateStep(), id: 'a2' }];
    h.state.stepsByAutomationId = {
      a1: [
        { id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: null, step_config: { automation_id: 'a2', start_step: 3, end_step: 5 } },
        { id: 'after', automation_id: 'a1', step_type: 'update_contact_field', position: 1,
          parent_step_id: null, step_config: { field: 'company', value: 'parent' } },
      ],
      a2: Array.from({ length: 6 }, (_, position) => ({
        id: `child${position}`, automation_id: 'a2', step_type: 'update_contact_field',
        position, parent_step_id: null, step_config: { field: 'company', value: `A${position + 1}` },
      })),
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.logAutomationIds).toEqual(['a1', 'a2']);
    expect(h.state.updateCalls).toHaveLength(4);
  });

  it('keeps the A5 boundary when A3 waits and then resumes the parent', async () => {
    h.state.owned = { id: 'c1' };
    h.state.logStatus = 'partial';
    h.state.automations = [automationWithUpdateStep(), { ...automationWithUpdateStep(), id: 'a2' }];
    h.state.stepsByAutomationId = {
      a1: [
        { id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: null, step_config: { automation_id: 'a2', start_step: 3, end_step: 5 } },
        { id: 'after', automation_id: 'a1', step_type: 'update_contact_field', position: 1,
          parent_step_id: null, step_config: { field: 'company', value: 'parent' } },
      ],
      a2: [
        { id: 'before', automation_id: 'a2', step_type: 'update_contact_field', position: 0,
          parent_step_id: null, step_config: { field: 'company', value: 'A1' } },
        { id: 'wait', automation_id: 'a2', step_type: 'wait', position: 2,
          parent_step_id: null, step_config: { amount: 10, unit: 'minutes' } },
        ...[3, 4, 5].map(position => ({ id: `child${position}`, automation_id: 'a2',
          step_type: 'update_contact_field', position, parent_step_id: null,
          step_config: { field: 'company', value: `A${position + 1}` } })),
      ],
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.pendingInserts).toHaveLength(2);
    const childPending = h.state.pendingInserts[0];
    expect(childPending.context).toEqual(expect.objectContaining({
      automation_step_end_by_id: expect.objectContaining({ a2: 4 }),
    }));
    h.state.logStatus = 'success';
    await resumePendingExecution({
      id: 'child-pending', automation_id: 'a2', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log2', parent_step_id: null, branch: null,
      next_step_position: 3, context: childPending.context as { conversation_id: string },
    });
    expect(h.state.updateCalls).toHaveLength(2);
    await resumePendingExecution({
      id: 'parent-pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 1, context: h.state.pendingInserts[1].context as { conversation_id: string },
    });
    expect(h.state.updateCalls).toHaveLength(3);
  });

  it('holds the parent after a linked block schedules its own wait', async () => {
    h.state.owned = { id: 'c1' };
    h.state.logStatus = 'partial';
    h.state.automations = [automationWithUpdateStep(), { ...automationWithUpdateStep(), id: 'a2' }];
    h.state.stepsByAutomationId = {
      a1: [
        { id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: null, step_config: { automation_id: 'a2' } },
        { id: 'after', automation_id: 'a1', step_type: 'update_contact_field', position: 1,
          parent_step_id: null, step_config: { field: 'company', value: 'after child' } },
      ],
      a2: [{ id: 'wait', automation_id: 'a2', step_type: 'wait', position: 0,
        parent_step_id: null, step_config: { amount: 10, unit: 'minutes' } }],
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.pendingInserts).toHaveLength(2);
    expect(h.state.pendingInserts[1]).toEqual(expect.objectContaining({
      automation_id: 'a1', next_step_position: 1,
      context: expect.objectContaining({ await_child_log_id: 'log2' }),
    }));
    expect(h.state.updateCalls).toHaveLength(0);
    h.state.logStatus = 'success';
    await resumePendingExecution({
      id: 'parent-pending', automation_id: 'a1', account_id: ACCOUNT, user_id: 'u1',
      contact_id: 'c1', log_id: 'log1', parent_step_id: null, branch: null,
      next_step_position: 1, context: h.state.pendingInserts[1].context as { conversation_id: string },
    });
    expect(h.state.updateCalls).toHaveLength(1);
  });

  it('runs the selected active automation in the same account', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [
      automationWithUpdateStep(),
      { ...automationWithUpdateStep(), id: 'a2', name: 'Segundo bloque' },
    ];
    h.state.stepsByAutomationId = {
      a1: [{
        id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
        parent_step_id: null, step_config: { automation_id: 'a2' },
      }],
      a2: [{
        id: 'message', automation_id: 'a2', step_type: 'send_message', position: 0,
        parent_step_id: null, step_config: { text: 'Continuacion segura' },
      }],
    };

    expect(await runAutomationById({
      accountId: ACCOUNT,
      automationId: 'a1',
      contactId: 'c1',
      conversationId: 'chat',
    })).toBe(true);
    expect(h.state.logAutomationIds).toEqual(['a1', 'a2']);
  });

  it('blocks a circular link without starting the same automation twice', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep()];
    h.state.stepsByAutomationId = {
      a1: [{
        id: 'loop', automation_id: 'a1', step_type: 'run_automation', position: 0,
        parent_step_id: null, step_config: { automation_id: 'a1' },
      }],
    };

    await runAutomationById({
      accountId: ACCOUNT,
      automationId: 'a1',
      contactId: 'c1',
      conversationId: 'chat',
    });
    expect(h.state.logAutomationIds).toEqual(['a1']);
  });

  it('allows a bounded return to an ancestor when that range has no automation links', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep(), { ...automationWithUpdateStep(), id: 'a2' }];
    h.state.stepsByAutomationId = {
      a1: [
        { id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: null, step_config: { automation_id: 'a2' } },
        { id: 'safe', automation_id: 'a1', step_type: 'update_contact_field', position: 1,
          parent_step_id: null, step_config: { field: 'company', value: 'safe return' } },
      ],
      a2: [{ id: 'return', automation_id: 'a2', step_type: 'run_automation', position: 0,
        parent_step_id: null, step_config: { automation_id: 'a1', start_step: 2, end_step: 2 } }],
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.logAutomationIds).toEqual(['a1', 'a2', 'a1']);
    expect(h.state.updateCalls).toHaveLength(2);
  });

  it('keeps the question and timed continuation when a material reply has no saved course to restore', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [
      { ...automationWithUpdateStep(), name: 'Clase solicitada',
        trigger_config: { course_detour: true, course_response_only: true } },
      { ...automationWithUpdateStep(), id: 'a2', name: 'Curso guardado' },
    ];
    h.state.stepsByAutomationId = {
      a1: [{ id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
        parent_step_id: null, step_config: { automation_id: 'a2', start_step: 1, end_step: 4 } }],
      a2: [
        { id: 'material', automation_id: 'a2', step_type: 'send_message', position: 0,
          parent_step_id: null, step_config: { text: 'Material solicitado' } },
        { id: 'question', automation_id: 'a2', step_type: 'send_message', position: 1,
          parent_step_id: null, step_config: { text: '¿Activamos tu promoción?' } },
        { id: 'wait', automation_id: 'a2', step_type: 'wait', position: 2,
          parent_step_id: null, step_config: { amount: 5, unit: 'minutes' } },
        { id: 'next', automation_id: 'a2', step_type: 'update_contact_field', position: 3,
          parent_step_id: null, step_config: { field: 'company', value: 'Seguimiento' } },
      ],
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(vi.mocked(engineSendText).mock.calls.map(([input]) => input.text)).toEqual([
      'Material solicitado', '¿Activamos tu promoción?',
    ]);
    expect(h.state.pendingInserts).toEqual(expect.arrayContaining([
      expect.objectContaining({ automation_id: 'a2', next_step_position: 3, status: 'pending' }),
    ]));
    expect(h.state.updateCalls).toHaveLength(0);
  });

  it('blocks a bounded return when a nested branch contains an automation link', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [automationWithUpdateStep(), { ...automationWithUpdateStep(), id: 'a2' }];
    h.state.stepsByAutomationId = {
      a1: [
        { id: 'link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: null, step_config: { automation_id: 'a2' } },
        { id: 'branch', automation_id: 'a1', step_type: 'update_contact_field', position: 1,
          parent_step_id: null, step_config: { field: 'company', value: 'unlinked root' } },
        { id: 'nested-link', automation_id: 'a1', step_type: 'run_automation', position: 0,
          parent_step_id: 'branch', step_config: { automation_id: 'a2' } },
      ],
      a2: [{ id: 'return', automation_id: 'a2', step_type: 'run_automation', position: 0,
        parent_step_id: null, step_config: { automation_id: 'a1', start_step: 2, end_step: 2 } }],
    };
    await runAutomationById({ accountId: ACCOUNT, automationId: 'a1', contactId: 'c1', conversationId: 'chat' });
    expect(h.state.logAutomationIds.filter(id => id === 'a1')).toHaveLength(1);
  });
});

describe('automated inbound guard', () => {
  it('consumes an explicit bot response before loading automations', async () => {
    const matched = await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: 'new_message_received',
      contactId: 'c1',
      context: { message_text: 'Este es un mensaje automatico. No responda a este mensaje.' },
    });

    expect(matched).toBe(true);
    expect(h.state.fromCalls).not.toContain('automations');
    expect(h.state.logAutomationIds).toEqual([]);
  });
});

describe("runAutomationsForTrigger — tenant isolation", () => {
  it("refuses to dispatch when the contact is not in the account (GHSA-63cv-2c49-m5v3)", async () => {
    // Ownership lookup returns nothing — the contact belongs to another tenant.
    h.state.owned = null;
    // If the guard failed, this automation would run an update_contact_field step.
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "victim-contact-uuid",
      context: { message_text: "manual trigger" },
    });

    // Bailed at the guard: never fetched automations, never wrote a contact.
    expect(h.state.fromCalls).toContain("contacts");
    expect(h.state.fromCalls).not.toContain("automations");
    expect(h.state.updateCalls).toHaveLength(0);
  });

  it("proceeds past the guard when the contact belongs to the account", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = []; // no matching automations; just prove we got past the guard

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.fromCalls).toContain("automations");
  });

  it("scopes the update_contact_field write to the automation's account", async () => {
    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [updateStep()];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.updateCalls).toHaveLength(1);
    const filters = h.state.updateCalls[0].filters;
    expect(filters).toContainEqual(["eq", "id", "c1"]);
    expect(filters).toContainEqual(["eq", "account_id", ACCOUNT]);
  });
});

describe('greeting continuity dispatch', () => {
  const greetings = [INITIAL_GREETING_ID, RETURN_GREETING_ID].map((id) => ({
    id, account_id: ACCOUNT, user_id: 'u1', trigger_type: 'keyword_match',
    trigger_config: { match_type: 'exact', keywords: ['hola'] }, is_active: true,
  }));

  it.each([
    ['2026-10-12T12:01:00.000Z', RETURN_GREETING_ID],
    ['2026-10-12T12:00:00.000Z', INITIAL_GREETING_ID],
  ])('runs only the right existing greeting and preserves pending waits', async (previous, expected) => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Hola!', conversation_id: 'chat', previous_inbound_at: previous,
        inbound_at: '2026-10-12T15:00:00.000Z' } });
    expect(h.state.logAutomationIds).toEqual([expected]);
    expect(h.state.pendingCancels).toBe(0);
  });

  it('consumes the third and later generic greetings without repeating the return menu', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    h.state.latestGreetingAutomationId = RETURN_GREETING_ID;
    const matched = await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Hola!', conversation_id: 'chat', previous_inbound_at: '2026-10-12T14:00:00.000Z',
        inbound_at: '2026-10-12T15:00:00.000Z' } });
    expect(matched).toBe(true);
    expect(h.state.logAutomationIds).toEqual([]);
    expect(h.state.pendingCancels).toBe(0);
  });

  it('recognizes the new initial greeting even when a wait left its log partial', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    h.state.greetingHistory = [
      { automation_id: INITIAL_GREETING_ID, status: 'partial' },
      { automation_id: RETURN_GREETING_ID, status: 'success' },
    ];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Hola!', conversation_id: 'chat', previous_inbound_at: '2026-10-12T14:00:00.000Z',
        inbound_at: '2026-10-12T15:00:00.000Z' } });
    expect(h.state.logAutomationIds).toEqual([RETURN_GREETING_ID]);
  });

  it('does not let a return greeting from yesterday silence a new inbound greeting', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    h.state.greetingHistory = [{ automation_id: RETURN_GREETING_ID, status: 'success',
      created_at: '2026-10-16T18:04:30.061Z' }];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'hOLA', conversation_id: 'chat', previous_inbound_at: '2026-10-17T15:30:38.000Z',
        inbound_at: '2026-10-17T16:17:56.000Z' } });
    expect(h.state.logAutomationIds).toEqual([RETURN_GREETING_ID]);
    expect(h.state.pendingCancels).toBe(0);
  });

  it('still suppresses the same menu when it was sent within the current three-hour window', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    h.state.greetingHistory = [{ automation_id: RETURN_GREETING_ID, status: 'success',
      created_at: '2026-10-17T16:17:56.000Z' }];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Hola', conversation_id: 'chat', previous_inbound_at: '2026-10-17T16:17:56.000Z',
        inbound_at: '2026-10-17T16:18:47.000Z' } });
    expect(h.state.logAutomationIds).toEqual([]);
    expect(h.state.pendingCancels).toBe(0);
  });

  it('starts a new cycle after three hours without a customer message', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = greetings;
    h.state.latestGreetingAutomationId = RETURN_GREETING_ID;
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Hola!', conversation_id: 'chat', previous_inbound_at: '2026-10-12T12:00:00.000Z',
        inbound_at: '2026-10-12T15:00:00.000Z' } });
    expect(h.state.logAutomationIds).toEqual([INITIAL_GREETING_ID]);
  });
});

describe('overlapping keyword routes', () => {
  it('ignores a blank keyword rather than matching every inbound text', () => {
    const automation = { ...automationWithUpdateStep(), trigger_type: 'keyword_match',
      trigger_config: { keywords: ['', 'farmacia'], match_type: 'contains' } } as Automation;
    expect(triggerMatches(automation, { message_text: 'Quiero nutrición' })).toBe(false);
    expect(triggerMatches(automation, { message_text: 'Quiero farmacia' })).toBe(true);
  });
  it('runs only the most specific block for one inbound message', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [
      { ...automationWithUpdateStep(), id: 'broad', trigger_type: 'keyword_match',
        trigger_config: { keywords: ['super promo'], match_type: 'contains' } },
      { ...automationWithUpdateStep(), id: 'course', trigger_type: 'keyword_match',
        trigger_config: { keywords: ['super promo farmacia'], match_type: 'contains' } },
    ];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Quiero la Super Promo Farmacia', conversation_id: 'chat' } });
    expect(h.state.logAutomationIds).toEqual(['course']);
  });

  it('uses the older block when exact keywords have equal specificity', async () => {
    h.state.owned = { id: 'c1' };
    h.state.automations = [
      { ...automationWithUpdateStep(), id: 'newer', created_at: '2026-10-12', trigger_type: 'keyword_match',
        trigger_config: { keywords: ['quiero inscribirme'], match_type: 'exact' } },
      { ...automationWithUpdateStep(), id: 'older', created_at: '2026-10-10', trigger_type: 'keyword_match',
        trigger_config: { keywords: ['quiero inscribirme'], match_type: 'exact' } },
    ];
    await runAutomationsForTrigger({ accountId: ACCOUNT, triggerType: 'keyword_match', contactId: 'c1',
      context: { message_text: 'Quiero inscribirme', conversation_id: 'chat' } });
    expect(h.state.logAutomationIds).toEqual(['older']);
  });
});

describe("update_contact_field — custom fields", () => {
  it("upserts contact_custom_values when the field is account-owned", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = { id: "cf1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:cf1", "Premium")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // No direct contacts column write for a custom field.
    expect(h.state.updateCalls).toHaveLength(0);
    expect(h.state.upsertCalls).toHaveLength(1);
    expect(h.state.upsertCalls[0].payload).toEqual({
      contact_id: "c1",
      custom_field_id: "cf1",
      value: "Premium",
    });
  });

  it("interpolates {{ vars.* }} into the custom value", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = { id: "cf1" };
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:cf1", "{{ vars.source }}")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: { vars: { source: "WhatsApp Ad" } },
    });

    expect(h.state.upsertCalls).toHaveLength(1);
    expect(
      (h.state.upsertCalls[0].payload as { value: string }).value,
    ).toBe("WhatsApp Ad");
  });

  it("refuses to write a custom field from another account", async () => {
    h.state.owned = { id: "c1" };
    h.state.ownedCustomField = null; // account-scoped lookup finds nothing
    h.state.automations = [automationWithUpdateStep()];
    h.state.steps = [customStep("custom:foreign-cf", "x")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    expect(h.state.upsertCalls).toHaveLength(0);
    expect(h.state.updateCalls).toHaveLength(0);
  });
});

describe("send_webhook — SSRF guard (GHSA-8jqh-598v-rfxc)", () => {
  it("refuses a private / link-local destination and never calls fetch", async () => {
    const fetchSpy = vi.fn(async () => ({ ok: true, status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);

    h.state.owned = { id: "c1" };
    h.state.automations = [automationWithUpdateStep()];
    // Aimed at the cloud metadata endpoint — the classic SSRF target.
    h.state.steps = [webhookStep("http://169.254.169.254/latest/meta-data/")];

    await runAutomationsForTrigger({
      accountId: ACCOUNT,
      triggerType: "new_message_received",
      contactId: "c1",
      context: {},
    });

    // The automation matched and its steps were loaded (so we genuinely
    // reached the send_webhook case)...
    expect(h.state.fromCalls).toContain("automation_steps");
    // ...yet the guard blocked it before any outbound request left the box.
    expect(fetchSpy).not.toHaveBeenCalled();

    vi.unstubAllGlobals();
  });
});

function webhookStep(url: string) {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "send_webhook",
    position: 0,
    parent_step_id: null,
    step_config: { url, headers: { "Metadata-Flavor": "Google" }, body_template: "{}" },
  };
}

function automationWithUpdateStep() {
  return {
    id: "a1",
    account_id: ACCOUNT,
    user_id: "u1",
    trigger_type: "new_message_received",
    trigger_config: {},
    is_active: true,
  };
}

function updateStep() {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "update_contact_field",
    position: 0,
    parent_step_id: null,
    step_config: { field: "company", value: "pwned-by-automation" },
  };
}

function customStep(field: string, value: string) {
  return {
    id: "s1",
    automation_id: "a1",
    step_type: "update_contact_field",
    position: 0,
    parent_step_id: null,
    step_config: { field, value },
  };
}

describe("triggerMatches — interactive_reply", () => {
  function automation(reply_ids: string[]): Automation {
    return {
      id: "a1",
      account_id: ACCOUNT,
      user_id: "u1",
      name: "menu step",
      trigger_type: "interactive_reply",
      trigger_config: { reply_ids },
      is_active: true,
      execution_count: 0,
      created_at: "",
      updated_at: "",
    };
  }

  it("matches when the tapped id is in reply_ids (exact)", () => {
    expect(
      triggerMatches(automation(["yes", "no"]), { interactive_reply_id: "yes" }),
    ).toBe(true);
  });

  it("does not match a different id", () => {
    expect(
      triggerMatches(automation(["yes"]), { interactive_reply_id: "maybe" }),
    ).toBe(false);
  });

  it("does not match on a substring (exact only)", () => {
    expect(
      triggerMatches(automation(["yes"]), { interactive_reply_id: "yes_please" }),
    ).toBe(false);
  });

  it("does not match when no reply id is present or config is empty", () => {
    expect(triggerMatches(automation(["yes"]), {})).toBe(false);
    expect(triggerMatches(automation([]), { interactive_reply_id: "yes" })).toBe(false);
  });
});

it('keeps a prepared-menu choice in the source offer variant',async()=>{
 h.state.owned={id:'c1'};
 const base=automationWithUpdateStep();
 h.state.automations=[{...base,id:'source-course',trigger_type:'keyword_match',trigger_config:{keywords:['Farmacia'],match_type:'exact',offer_variant:'49.90'}},{...base,id:'old-malla',created_at:'2020-01-01',trigger_type:'keyword_match',trigger_config:{keywords:['Malla de Farmacia'],match_type:'exact',offer_variant:'79.90'}},{...base,id:'correct-malla',created_at:'2026-01-01',trigger_type:'keyword_match',trigger_config:{keywords:['Malla de Farmacia'],match_type:'exact',offer_variant:'49.90'}}];
 await runAutomationsForTrigger({accountId:ACCOUNT,contactId:'c1',triggerType:'keyword_match',context:{conversation_id:'chat',message_text:'Malla de Farmacia',manual_agent_id:'agent',manual_command_run_id:'command',manual_source_automation_id:'source-course'}});
 expect(h.state.logAutomationIds).toEqual(['correct-malla']);
});
