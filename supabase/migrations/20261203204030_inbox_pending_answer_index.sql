-- Accelerate the existing pending-contact count without changing its RLS,
-- visibility boundaries, result, or sent/read semantics. The old plan scanned
-- each chat's messages before checking the answer timestamp.
-- Run outside a transaction so writes can continue while the index builds.
CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_confirmed_answer_window
  ON public.messages (conversation_id, created_at DESC)
  WHERE sender_type IN ('agent','bot')
    AND status IN ('sent','delivered','read');

-- Match the existing Inbox's initial 151-row window and older-message pages.
CREATE INDEX CONCURRENTLY IF NOT EXISTS messages_conversation_recent_window
  ON public.messages (conversation_id, created_at DESC, id DESC);
