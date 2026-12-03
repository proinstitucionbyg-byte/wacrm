'use client';

import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { createClient } from '@/lib/supabase/client';
import {
  CONVERSATION_SELECT,
  isUnassignedActiveConversation,
  matchesContactFilters,
  matchesConversationSearch,
  conversationSearchMatch,
  normalizeConversations,
} from '@/lib/inbox/conversations';
import { cn } from '@/lib/utils';
import type { Conversation, ConversationStatus, Tag } from '@/types';
import { Search, ChevronDown, X } from 'lucide-react';
import { formatDistanceToNow } from 'date-fns';
import { useTranslations } from 'next-intl';
import Link from 'next/link';
import { Input } from '@/components/ui/input';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ScrollArea } from '@/components/ui/scroll-area';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
} from '@/components/ui/dialog';
import { TagManager } from '@/components/settings/tag-manager';
import { useCan } from '@/hooks/use-can';
import { usePendingPaymentCount } from '@/hooks/use-pending-payment-count';
import { toast } from 'sonner';
import { isVisibleInInbox } from '@/lib/inbox/cleanup';
import { createCoalescedRefresh } from '@/lib/inbox/coalesced-refresh';
import { InboxRecovery } from './inbox-recovery';
import { GroupedTags } from './grouped-tags';
import { InboxBulkCleanup } from './inbox-cleanup';

interface ConversationListProps {
  activeConversationId: string | null;
  onSelect: (conversation: Conversation) => void;
  conversations: Conversation[];
  onConversationsLoaded: (conversations: Conversation[]) => void;
  /**
   * Increment to force the fetch effect below to refire. The parent
   * bumps this on realtime reconnect / tab visibility → visible so the
   * list catches up on any events sent while the WS was disconnected
   * or the tab was throttled. Optional so existing callers keep working.
   */
  resyncToken?: number;
}

type InboxFilter = ConversationStatus | 'all' | 'unread' | 'unassigned';
const CONVERSATION_RENDER_BATCH = 60;

export function ConversationList({
  activeConversationId,
  onSelect,
  conversations,
  onConversationsLoaded,
  resyncToken = 0,
}: ConversationListProps) {
  const t = useTranslations('Inbox.conversationList');
  const canAssign = useCan('inbox.assign');

  const FILTER_OPTIONS: { label: string; value: InboxFilter }[] = useMemo(
    () => [
      { label: t('filterAll'), value: 'all' },
      { label: t('filterUnread'), value: 'unread' },
      { label: t('filterOpen'), value: 'open' },
      { label: t('filterPending'), value: 'pending' },
      { label: t('filterClosed'), value: 'closed' },
      ...(canAssign ? [{ label: t('filterUnassigned'), value: 'unassigned' as const }] : []),
    ],
    [t, canAssign]
  );

  const [search, setSearch] = useState('');
  const searchInputRef=useRef<HTMLInputElement>(null);
  useEffect(()=>{const focus=()=>searchInputRef.current?.focus();window.addEventListener('wacrm:focus-inbox-search',focus);if(new URLSearchParams(window.location.search).get('focusSearch')==='1')focus();return()=>window.removeEventListener('wacrm:focus-inbox-search',focus);},[]);
  const [filter, setFilter] = useState<InboxFilter>('all');
  const [remoteSearch, setRemoteSearch] = useState<{query:string;unread:boolean;rows:Conversation[]}>({query:'',unread:false,rows:[]});
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchError, setSearchError] = useState('');
  useEffect(() => {
    const query=search.trim(),unread=filter==='unread';if(query.length<2&&!unread){setSearchBusy(false);return;}
    setRemoteSearch({query,unread,rows:[]});setSearchBusy(true);setSearchError('');
    const controller=new AbortController();
    const timer=setTimeout(async()=>{
      setSearchBusy(true);setSearchError('');
      try{
        let offset=0,more=true;const rows:Conversation[]=[];
        while(more&&!controller.signal.aborted){
          const response=await fetch('/api/inbox/conversations/search?'+new URLSearchParams({q:query,unread:unread?'1':'0',offset:String(offset)}),{signal:AbortSignal.any([controller.signal,AbortSignal.timeout(30000)])});
          const data=await response.json();if(!response.ok)throw new Error(data.error||'No se pudo completar la búsqueda.');
          rows.push(...data.conversations);more=data.hasMore;offset=data.nextOffset;
          if(!controller.signal.aborted)setRemoteSearch({query,unread,rows:[...new Map(rows.map(row=>[row.id,row])).values()]});
        }
      }catch{if(!controller.signal.aborted)setSearchError('La búsqueda completa no terminó. Vuelve a intentarlo.');}
      finally{if(!controller.signal.aborted)setSearchBusy(false);}
    },350);
    return()=>{clearTimeout(timer);controller.abort();};
  },[search,filter,resyncToken]);
  const [visibleLimit, setVisibleLimit] = useState(CONVERSATION_RENDER_BATCH);
  const [loading, setLoading] = useState(() => conversations.length===0);
  const [loadError,setLoadError]=useState(''),[loadAttempt,setLoadAttempt]=useState(0),[loadingOlder,setLoadingOlder]=useState(false);
  // Contact-based filters (issue #272). Tags use OR logic (a conversation
  // matches if its contact carries any selected tag), consistent with
  // Broadcast audience filtering. Company is an exact match on the field.
  const [tags, setTags] = useState<Tag[]>([]);
  const [selectedTagIds, setSelectedTagIds] = useState<string[]>([]);
  const [selectedCompany, setSelectedCompany] = useState<string | null>(null);
  const canTag = useCan('inbox.tag'),
    canClear = useCan('inbox_management.conversations'),
    canManageTags = useCan('tags.manage'),
    canViewPayments = useCan('payments.view');
  const pendingPayments = usePendingPaymentCount(canViewPayments);
  const [checkedChats, setCheckedChats] = useState<string[]>([]),
    [labelOpen, setLabelOpen] = useState(false),
    [managerOpen, setManagerOpen] = useState(false),
    [tagBusy, setTagBusy] = useState(false),
    [labelsRevision, setLabelsRevision] = useState(0);
  useEffect(() => {
    if (!checkedChats.length && !labelOpen) return;
    const exitSelection = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing) return;
      setLabelOpen(false);
      setCheckedChats([]);
    };
    document.addEventListener('keydown', exitSelection, true);
    return () => document.removeEventListener('keydown', exitSelection, true);
  }, [checkedChats.length, labelOpen]);
  useEffect(()=>{const refresh=()=>setLabelsRevision(v=>v+1);window.addEventListener('wacrm:labels-updated',refresh);return()=>window.removeEventListener('wacrm:labels-updated',refresh);},[]);
  async function applyLabel(remove: boolean, tag: string) {
    setTagBusy(true);
    try {
      const res = await fetch('/api/inbox/labels', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            conversations: checkedChats,
            tag,
            remove,
          }),
        }),
        data = await res.json();
      if (!res.ok) throw Error(data.error);
      setLabelsRevision((x) => x + 1);
      window.dispatchEvent(new Event('wacrm:labels-updated'));
      toast.success(remove ? 'Etiqueta retirada' : 'Chats etiquetados');
    } catch (e) {
      toast.error(e instanceof Error ? e.message : 'No se pudo etiquetar');
    } finally {
      setTagBusy(false);
    }
  }
  const checkedTagCounts = new Map<string, number>();
  for (const chat of conversations.filter((chat) => checkedChats.includes(chat.id))) {
    for (const tag of chat.contact?.tags ?? []) checkedTagCounts.set(tag.id, (checkedTagCounts.get(tag.id) ?? 0) + 1);
  }

  // Keep the latest callback in a ref so the fetch effect below can
  // have a stable, empty-dep identity. Previously the fetch useCallback
  // depended on `onConversationsLoaded`, which depends on the parent's
  // `deepLinkConvId` — so every URL change (including one the parent
  // triggered via router.replace after a click) caused a fresh
  // conversations fetch. That extra refetch was the trigger for the
  // deep-link auto-select running a second time and wiping the active
  // thread's messages.
  // Mutation lives in an effect (not render) per React 19's refs rule;
  // the fetch runs once on mount so it's fine to read the slightly
  // older value — the very next render updates the ref for any
  // subsequent async completion.
  const onConversationsLoadedRef = useRef(onConversationsLoaded);
  useEffect(() => {
    onConversationsLoadedRef.current = onConversationsLoaded;
  });

  const historyRefreshRef = useRef<ReturnType<typeof createCoalescedRefresh> | null>(null);
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;

    const abort=new AbortController();
    const refresh = createCoalescedRefresh(async () => {
      const page=async(offset:number):Promise<{conversations:Conversation[];hasMore:boolean;nextOffset:number}>=>{
        const response=await fetch('/api/inbox/conversations/search?browse=1&offset='+offset,{signal:AbortSignal.any([abort.signal,AbortSignal.timeout(30000)])});
        const data=await response.json();if(!response.ok)throw new Error(data.error||'No se pudo cargar el Inbox.');return data;
      };
      try{
        const first=await page(0);if(cancelled)return;
        let recent=first.conversations;
        const requested=new URLSearchParams(window.location.search).get('c');
        if(requested&&/^[a-f0-9-]{36}$/i.test(requested)&&!recent.some(row=>row.id===requested)){
          const target=await supabase.from('conversations').select(CONVERSATION_SELECT).eq('id',requested).abortSignal(AbortSignal.any([abort.signal,AbortSignal.timeout(8000)])).maybeSingle();
          if(!target.error&&target.data)recent=[...normalizeConversations([target.data]),...recent];
        }
        if(cancelled)return;
        onConversationsLoadedRef.current(recent.filter(isVisibleInInbox));setLoading(false);setLoadError('');
        if(!first.hasMore)return;
        setLoadingOlder(true);
        // Fetch authorized IDs first; avoid evaluating every chat's RLS before each sorted page.
        for(let offset=first.nextOffset;!cancelled;){
          const next=await page(offset);if(cancelled)return;
          recent=[...new Map([...recent,...next.conversations].map(row=>[row.id,row])).values()];
          onConversationsLoadedRef.current(recent.filter(isVisibleInInbox));
          if(!next.hasMore)break;offset=next.nextOffset;
        }
      }catch(error){
        if(!cancelled){console.error('Failed to fetch conversations:',error);setLoadError('No se pudo completar la carga. Puedes reintentar sin recargar el CRM.');}
      }finally{if(!cancelled){setLoading(false);setLoadingOlder(false);}}
    });
    historyRefreshRef.current = refresh;
    return () => {
      cancelled = true;refresh.dispose();abort.abort();
      historyRefreshRef.current = null;
    };
  }, []);

  // Reconnects/focus changes must not abort a history pass halfway through
  // and repeatedly restart at page zero. Queue one complete authorized pass.
  useEffect(() => {
    void historyRefreshRef.current?.request();
  }, [resyncToken, labelsRevision, loadAttempt]);

  // Tag definitions for the filter picker — refreshed on inbox resynchronization.
  // stay stable regardless of which conversations happen to be loaded.
  useEffect(() => {
    const supabase = createClient();
    let cancelled = false;
    (async () => {
      const { data } = await supabase.from('tags').select('*').order('name');
      if (!cancelled && data) setTags(data as Tag[]);
    })();
    return () => {
      cancelled = true;
    };
  }, [resyncToken, labelsRevision]);

  // Company options are derived from the loaded conversations — there's no
  // separate companies table, and only companies with a live conversation
  // are worth offering as an inbox filter.
  const companies = useMemo(() => {
    const set = new Set<string>();
    for (const c of conversations) {
      const co = c.contact?.company?.trim();
      if (co) set.add(co);
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b));
  }, [conversations]);

  const tagsById = useMemo(() => {
    const m = new Map<string, Tag>();
    for (const t of tags) m.set(t.id, t);
    return m;
  }, [tags]);

  const filtered = useMemo(() => {
    const remoteMatches=remoteSearch.query===search.trim()&&remoteSearch.unread===(filter==='unread');
    const remoteActive=remoteMatches&&(search.trim().length>=2||filter==='unread');
    // Fresh realtime rows override their remote snapshot without dropping old search hits.
    const currentById=new Map(conversations.map(row=>[row.id,row]));
    let result = (remoteActive?remoteSearch.rows.map(row=>currentById.get(row.id)??row):conversations).filter(isVisibleInInbox);

    if (filter === 'unread') {
      result = result.filter((c) => c.unread_count > 0);
    } else if (filter === 'unassigned') {
      result = result.filter(isUnassignedActiveConversation);
    } else if (filter !== 'all') {
      result = result.filter((c) => c.status === filter);
    }

    // Contact-based filters (tags via OR logic, exact company match).
    if (selectedTagIds.length > 0 || selectedCompany !== null) {
      result = result.filter((c) =>
        matchesContactFilters(c, {
          tagIds: selectedTagIds,
          company: selectedCompany,
        })
      );
    }

    if (search.trim()&&!remoteActive) {
      result = result.filter((c) => matchesConversationSearch(c, search));
    }

    return result.sort((a, b) =>
      (search.trim() ? Number(conversationSearchMatch(a,search)!=='contact')-Number(conversationSearchMatch(b,search)!=='contact') : 0) ||
      (b.last_message_at ? Date.parse(b.last_message_at) : 0) -
      (a.last_message_at ? Date.parse(a.last_message_at) : 0) ||
      b.created_at.localeCompare(a.created_at)
    );
  }, [conversations, filter, search, remoteSearch, selectedTagIds, selectedCompany]);

  useEffect(() => {
    setVisibleLimit(CONVERSATION_RENDER_BATCH);
  }, [filter, search, selectedTagIds, selectedCompany]);

  const visibleConversations = useMemo(() => {
    const visible = filtered.slice(0, visibleLimit);
    if (
      activeConversationId &&
      !visible.some((conversation) => conversation.id === activeConversationId)
    ) {
      const active = filtered.find(
        (conversation) => conversation.id === activeConversationId,
      );
      if (active) return [...visible, active];
    }
    return visible;
  }, [activeConversationId, filtered, visibleLimit]);

  const toggleTag = useCallback((id: string) => {
    setSelectedTagIds((prev) =>
      prev.includes(id) ? prev.filter((t) => t !== id) : [...prev, id]
    );
  }, []);

  const clearContactFilters = useCallback(() => {
    setSelectedTagIds([]);
    setSelectedCompany(null);
  }, []);

  const hasContactFilters =
    selectedTagIds.length > 0 || selectedCompany !== null;

  const handleSearchChange = useCallback(
    (e: React.ChangeEvent<HTMLInputElement>) => {
      setSearch(e.target.value);
    },
    []
  );

  const handleSelect = useCallback(
    (conv: Conversation) => {
      onSelect(conv);
      setSearch('');
    },
    [onSelect]
  );

  const activeFilter = FILTER_OPTIONS.find((o) => o.value === filter);

  return (
    // w-full on mobile so the list occupies the whole viewport when it's
    // the single pane showing; fixed 320px on desktop where it shares the
    // row with the thread + contact sidebar.
    <div className="crm-conversation-list border-border bg-card flex h-full min-w-0 w-full flex-col overflow-hidden border-r lg:w-80">
      {/* Search + Filter */}
      <div className="crm-conversation-tools border-border space-y-2 border-b p-3 lg:space-y-3 lg:p-4">
        <div className="crm-list-quick-actions"><InboxRecovery onChanged={() => setLabelsRevision(value => value + 1)}/>
        {canViewPayments && (
          <Link
            href="/payments"
            className="block rounded-md border border-amber-500/40 p-2 text-center text-xs font-semibold text-amber-400"
          >
            VALIDACION DE PAGOS
            {pendingPayments > 0 && (
              <span aria-label={`${pendingPayments} pagos pendientes de validación`} className="ml-2 inline-flex min-w-5 items-center justify-center rounded-full bg-amber-400 px-1 text-[10px] font-bold text-slate-950">
                {pendingPayments}
              </span>
            )}
          </Link>
        )}
        </div>
        {(canTag || canClear) && (
          <div aria-label="Acciones de etiquetas" className="flex items-center gap-1 overflow-x-auto [&_button]:!h-5 [&_button]:!shrink-0 [&_button]:!px-1 [&_button]:!text-[9px] [&_svg]:!size-3">
            {canTag && <Button
              variant="outline"
              size="sm"
              disabled={!checkedChats.length}
              onClick={() => setLabelOpen(true)}
            >
              ETIQUETAR {checkedChats.length || ''}
            </Button>}
            <InboxBulkCleanup ids={checkedChats} onCleared={(ids) => {
              const cleared = new Set(ids);
              setCheckedChats((current) => current.filter((id) => !cleared.has(id)));
              onConversationsLoadedRef.current(conversations.filter((row) => !cleared.has(row.id)));
            }} />
            {checkedChats.length > 0 && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setCheckedChats([])}
              >
                CANCELAR
              </Button>
            )}
            {canManageTags && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setManagerOpen(true)}
              >
                CATALOGO
              </Button>
            )}
            {checkedChats.length > 0 && tags.filter((tag) => checkedTagCounts.has(tag.id)).map((tag) => (
              <button key={tag.id} type="button" title={`${tag.name} · ${checkedTagCounts.get(tag.id)}/${checkedChats.length} seleccionados`} disabled={tagBusy} onClick={() => void applyLabel(true, tag.id)} aria-label={`Retirar ${tag.name} de los chats seleccionados`} className="inline-flex h-5 w-20 shrink-0 items-center gap-0.5 rounded-full border px-1 text-[9px]" style={{ color: tag.color }}>
                <span className="truncate">{tag.name}</span><span className="shrink-0">{checkedTagCounts.get(tag.id)}/{checkedChats.length}</span><X className="h-3 w-3 shrink-0" />
              </button>
            ))}
          </div>
        )}
        <div className="relative">
          <Search className="text-muted-foreground absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2" />
          <Input
            ref={searchInputRef}
            aria-label="Buscar conversaciones"
            value={search}
            onChange={handleSearchChange}
            placeholder={t('searchPlaceholder')}
            className="h-11 rounded-xl border-slate-700 bg-slate-900/70 pl-9 text-base text-white placeholder:text-slate-400 focus:border-sky-500 focus:ring-1 focus:ring-sky-500 light:border-border light:bg-card light:text-foreground light:placeholder:text-muted-foreground lg:text-sm"
          />
        </div>

        <div className="flex items-center gap-1 overflow-x-auto whitespace-nowrap lg:flex-wrap lg:overflow-visible">
          <button type="button" aria-pressed={filter==='unread'} onClick={()=>setFilter(filter==='unread'?'all':'unread')}
            className={cn('inline-flex h-9 items-center gap-1.5 rounded-xl border px-2.5 text-xs font-semibold',filter==='unread'?'border-sky-400 bg-sky-500/20 text-sky-300':'border-slate-700 text-slate-300')}>
            <span className="size-2 rounded-full bg-sky-400"/>No leídos
          </button>
          <DropdownMenu>
          <DropdownMenuTrigger className="inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900/60 px-3 text-xs text-slate-300 transition-all duration-200 hover:border-sky-500 hover:bg-slate-800 hover:text-white light:border-border light:bg-card light:text-foreground light:hover:bg-secondary light:hover:text-sky-900 lg:h-9">
              {activeFilter?.label ?? t('filterAll')}
              <ChevronDown className="h-3 w-3" />
            </DropdownMenuTrigger>
            <DropdownMenuContent
              align="start"
              className="border-border bg-popover"
            >
              {FILTER_OPTIONS.map((opt) => (
                <DropdownMenuItem
                  key={opt.value}
                  onClick={() => setFilter(opt.value)}
                  className={cn(
                    'text-sm',
                    filter === opt.value
                      ? 'text-primary'
                      : 'text-popover-foreground'
                  )}
                >
                  {opt.label}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          {(search.trim().length>=2||filter==='unread')&&<span role="status" className="text-[10px] text-muted-foreground">{searchBusy?'Buscando en todo el historial…':searchError||''}</span>}

          {tags.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  'inline-flex h-11 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900/60 px-3 text-xs transition-all duration-200 hover:border-sky-500 hover:bg-slate-800 light:border-border light:bg-card light:hover:bg-secondary lg:h-9',
                  selectedTagIds.length > 0
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {t('tags')}
                {selectedTagIds.length > 0 && (
                  <span className="bg-primary text-primary-foreground flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-bold">
                    {selectedTagIds.length}
                  </span>
                )}
                <ChevronDown className="h-3 w-3" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="border-border bg-popover max-h-80 w-72 overflow-y-auto"
              >
                <GroupedTags tags={tags} selectedIds={selectedTagIds} renderTag={(t) => (
                  <DropdownMenuCheckboxItem
                    key={t.id}
                    checked={selectedTagIds.includes(t.id)}
                    onCheckedChange={() => toggleTag(t.id)}
                    onSelect={(event) => event.preventDefault()}
                    className="text-popover-foreground text-sm"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className="h-2 w-2 shrink-0 rounded-full"
                        style={{ backgroundColor: t.color }}
                      />
                      <span className="truncate">{t.name}</span>
                    </span>
                  </DropdownMenuCheckboxItem>
                )} />
              </DropdownMenuContent>
            </DropdownMenu>
          )}

          {companies.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger
                className={cn(
                  'inline-flex h-11 max-w-40 items-center justify-center gap-2 rounded-xl border border-slate-700 bg-slate-900/60 px-3 text-xs transition-all duration-200 hover:border-sky-500 hover:bg-slate-800 light:border-border light:bg-card light:hover:bg-secondary lg:h-9',
                  selectedCompany
                    ? 'text-primary'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                <span className="truncate">
                  {selectedCompany ?? t('company')}
                </span>
                <ChevronDown className="h-3 w-3 shrink-0" />
              </DropdownMenuTrigger>
              <DropdownMenuContent
                align="start"
                className="border-border bg-popover max-h-64 w-56"
              >
                <DropdownMenuItem
                  onClick={() => setSelectedCompany(null)}
                  className={cn(
                    'text-sm',
                    selectedCompany === null
                      ? 'text-primary'
                      : 'text-popover-foreground'
                  )}
                >
                  {t('allCompanies')}
                </DropdownMenuItem>
                {companies.map((co) => (
                  <DropdownMenuItem
                    key={co}
                    onClick={() => setSelectedCompany(co)}
                    className={cn(
                      'text-sm',
                      selectedCompany === co
                        ? 'text-primary'
                        : 'text-popover-foreground'
                    )}
                  >
                    <span className="truncate">{co}</span>
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        {hasContactFilters && (
          <div className="flex flex-wrap items-center gap-1">
            {selectedTagIds.map((id) => {
              const tag = tagsById.get(id);
              return (
                <button
                  key={id}
                  onClick={() => toggleTag(id)}
                  className="bg-muted text-foreground hover:bg-muted/70 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
                >
                  <span
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{
                      backgroundColor: tag?.color ?? 'var(--muted-foreground)',
                    }}
                  />
                  <span className="max-w-24 truncate">
                    {tag?.name ?? t('tags')}
                  </span>
                  <X className="h-3 w-3" />
                </button>
              );
            })}
            {selectedCompany && (
              <button
                onClick={() => setSelectedCompany(null)}
                className="bg-muted text-foreground hover:bg-muted/70 inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px]"
              >
                <span className="max-w-24 truncate">{selectedCompany}</span>
                <X className="h-3 w-3" />
              </button>
            )}
            <button
              onClick={clearContactFilters}
              className="text-muted-foreground hover:text-foreground px-1 text-[11px]"
            >
              {t('clearAll')}
            </button>
          </div>
        )}
      </div>

      {loadError&&<div role="alert" className="border-b border-amber-500/30 p-2 text-xs"><p>{loadError}</p><button type="button" className="mt-1 rounded border px-2 py-1" onClick={()=>setLoadAttempt(x=>x+1)}>Reintentar carga</button></div>}
      {loadingOlder&&<p role="status" className="px-2 py-1 text-[11px] text-muted-foreground">Cargando conversaciones anteriores…</p>}
      {/* Conversation Items.
          `min-h-0` is load-bearing: a flex child defaults to
          min-height:auto, so without it this ScrollArea grows to fit
          every conversation instead of shrinking to the remaining
          space — the list then overflows and gets clipped by the
          parent's overflow-hidden with no scrollbar (issue #229). */}
      <ScrollArea className="min-h-0 min-w-0 flex-1 bg-slate-950/20 light:bg-card-2">
        {loading ? (
          <div className="flex items-center justify-center py-12">
            <div className="border-primary h-5 w-5 animate-spin rounded-full border-2 border-t-transparent" />
          </div>
        ) : filtered.length === 0 ? (
          <div className="px-4 py-12 text-center">
            <p className="text-muted-foreground text-sm">
              {t('noConversations')}
            </p>
          </div>
        ) : (
          <div className="crm-conversation-rows flex flex-col gap-1 p-1">
            {visibleConversations.map((conv,index) => (
              <div
                key={conv.id}
                className="crm-conversation-row flex items-center"
                onContextMenu={(e) => {
                  if (!canTag) return;
                  e.preventDefault();
                  if (!checkedChats.includes(conv.id))
                    setCheckedChats([conv.id]);
                  setLabelOpen(true);
                }}
              >
                {search.trim() && (index===0 || (conversationSearchMatch(conv,search)==='contact')!==(conversationSearchMatch(visibleConversations[index-1],search)==='contact')) &&
                  <p className="w-full border-t border-border px-2 py-2 text-xs font-semibold text-muted-foreground">{conversationSearchMatch(conv,search)==='contact'?'CONTACTOS · NOMBRE O TELÉFONO':'COINCIDENCIAS EN MENSAJES'}</p>}
                {(canTag || canClear) && (
                  <input
                    type="checkbox"
                    aria-label={
                      'Seleccionar ' +
                      (conv.contact?.name || conv.contact?.phone || 'chat')
                    }
                    checked={checkedChats.includes(conv.id)}
                    onChange={(e) =>
                      setCheckedChats(
                        e.target.checked
                          ? [...checkedChats, conv.id]
                          : checkedChats.filter((id) => id !== conv.id)
                      )
                    }
                    className="ml-1 shrink-0"
                  />
                )}
                <ConversationItem
                  conversation={conv}
                  isActive={conv.id === activeConversationId}
                  onSelect={handleSelect}
                  t={t}
                />
              </div>
            ))}
            {visibleLimit < filtered.length && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="mx-3 mb-3"
                onClick={() =>
                  setVisibleLimit((current) =>
                    Math.min(current + CONVERSATION_RENDER_BATCH, filtered.length)
                  )
                }
              >
                Mostrar conversaciones anteriores ({filtered.length - visibleLimit})
              </Button>
            )}
          </div>
        )}
      </ScrollArea>
      <Dialog open={labelOpen} onOpenChange={setLabelOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>ETIQUETAR {checkedChats.length} CHAT(S)</DialogTitle>
            <DialogDescription>
              Aplica o retira una etiqueta de los chats seleccionados.
            </DialogDescription>
          </DialogHeader>
            <p className="text-sm text-muted-foreground">Marca para aplicar; desmarca para retirar. El número indica cuántos chats seleccionados tienen la etiqueta.</p>
            <div className="max-h-80 space-y-2 overflow-y-auto">
              <GroupedTags tags={tags.filter((t) => canManageTags || !t.kind || t.kind === 'process')}
                selectedIds={tags.filter(t => (checkedTagCounts.get(t.id) ?? 0) > 0).map(t => t.id)} renderTag={(t) => (
                  <label key={t.id} className="flex items-center gap-2 rounded-md border p-3 text-sm">
                    <input type="checkbox" disabled={tagBusy} checked={checkedTagCounts.get(t.id) === checkedChats.length && checkedChats.length > 0} onChange={(event) => void applyLabel(!event.target.checked, t.id)} />
                    <span style={{ color: t.color }}>{t.name}</span>
                    <span className="ml-auto text-muted-foreground">{checkedTagCounts.get(t.id) ?? 0}/{checkedChats.length}</span>
                  </label>
              )} />
            </div>
            <Button variant="outline" onClick={() => setLabelOpen(false)}>LISTO</Button>
        </DialogContent>
      </Dialog>
      <Dialog
        open={managerOpen}
        onOpenChange={(v) => {
          setManagerOpen(v);
          if (!v) setLabelsRevision((x) => x + 1);
        }}
      >
        <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>CATALOGO DE ETIQUETAS</DialogTitle>
            <DialogDescription>
              Estados de trabajo y destinatarios del chat.
            </DialogDescription>
          </DialogHeader>
          <TagManager />
        </DialogContent>
      </Dialog>
    </div>
  );
}

interface ConversationItemProps {
  conversation: Conversation;
  isActive: boolean;
  onSelect: (conversation: Conversation) => void;
  t: ReturnType<typeof useTranslations>;
}

function ConversationItem({
  conversation,
  isActive,
  onSelect,
  t,
}: ConversationItemProps) {
  const contact = conversation.contact;
  const displayName = contact?.name || contact?.phone || t('unknown');
  const initials = displayName.charAt(0).toUpperCase();

  const handleClick = useCallback(() => {
    onSelect(conversation);
  }, [onSelect, conversation]);

  const timeAgo = conversation.last_message_at
    ? formatDistanceToNow(new Date(conversation.last_message_at), {
        addSuffix: false,
      })
    : '';

  return (
    <button
      onClick={handleClick}
      aria-current={isActive ? "true" : undefined}
      className={cn(
        'crm-conversation-item group mx-2 my-1.5 flex w-[calc(100%-16px)] items-start gap-3 rounded-2xl px-4 py-3 text-left transition-all duration-200 hover:scale-[1.01] hover:bg-slate-800/70 hover:shadow-xl hover:shadow-sky-500/10 light:hover:bg-sky-50 light:hover:shadow-sm',
        isActive &&
          'border-l-4 border-sky-400 bg-gradient-to-r from-sky-500/20 via-sky-500/10 to-transparent shadow-[0_12px_32px_rgba(14,165,233,.22)] light:from-secondary light:via-card-2 light:to-card light:shadow-sm'
      )}
    >
      <div
        className={cn(
          'flex h-11 w-11 shrink-0 items-center justify-center rounded-full text-sm font-semibold text-white transition-all duration-200',
          isActive
            ? 'bg-sky-500 shadow-lg ring-2 shadow-sky-500/40 ring-sky-300'
            : 'bg-slate-800 ring-2 ring-slate-700 light:bg-sky-700 light:ring-sky-100'
        )}
      >
        {contact?.avatar_url ? (
          <img
            src={contact.avatar_url}
            alt={displayName}
            className={cn(
              'h-11 w-11 rounded-full object-cover transition-all duration-200',
              isActive ? 'ring-2 ring-sky-300' : 'ring-2 ring-slate-700'
            )}
          />
        ) : (
          initials
        )}
      </div>

      {/* Content */}
      <div className="min-w-0 flex-1">
        <div className="flex items-center justify-between gap-2">
          <span
            className={cn(
              'truncate text-sm transition-all duration-200',
              isActive
                ? 'font-semibold text-white light:text-sky-950'
                : 'font-medium text-slate-200 group-hover:text-white light:text-foreground light:group-hover:text-sky-900'
            )}
          >
            {displayName}
          </span>
          <span
            className={cn(
              'shrink-0 text-[11px] transition-colors duration-200',
              isActive ? 'text-sky-300 light:text-sky-700' : 'text-slate-400 light:text-muted-foreground'
            )}
          >
            {timeAgo}
          </span>
        </div>
        <div className="mt-0.5 flex items-center justify-between gap-2">
          <p
            className={cn(
              'truncate text-xs transition-colors duration-200',
              isActive
                ? 'text-slate-200 light:text-slate-700'
                : 'text-slate-400 group-hover:text-slate-300 light:text-muted-foreground light:group-hover:text-slate-700'
            )}
          >
            {conversation.last_message_text || t('noMessagesYet')}
          </p>
          <div className="flex shrink-0 items-center gap-1.5">
            {conversation.unread_count > 0 && (
              <span className="h-2.5 w-2.5 shrink-0 rounded-full bg-sky-400 shadow-[0_0_8px_#38bdf866]" aria-label="Conversación no leída" title="No leído" style={{width:10,height:10,minWidth:10,minHeight:10,padding:0,lineHeight:0}} />
            )}
            <span className="sr-only">Estado: {conversation.status}</span>
          </div>
        </div>
        <div className="mt-1 flex flex-wrap gap-1">
          {contact?.tags?.slice(0, 3).map((tag) => (
            <span
              key={tag.id}
              title={tag.name}
              className="inline-block h-5 w-20 truncate rounded-full px-1.5 text-[9px] leading-5"
              style={{ color: tag.color, backgroundColor: tag.color + '20' }}
            >
              {tag.name}
            </span>
          ))}
        </div>
      </div>
    </button>
  );
}
