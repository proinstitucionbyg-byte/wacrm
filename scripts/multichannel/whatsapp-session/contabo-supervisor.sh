#!/bin/sh
set -eu
W=personal_supabase-migration-export-whatsapp-worker-1
V=personal_supabase-migration-export_worker-sessions-final-20261106
R=personal_supabase-migration-export_worker-runtime-final
local_failures=0
sleep 30
while true; do
 state=$(docker inspect "$W" --format '{{.State.Status}}' 2>/dev/null || true)
 age=$(docker exec personal_supabase-migration-export-db-1 psql -U supabase_admin -d migration_final_20261106_210600 -Atc "select coalesce(extract(epoch from now()-max(seen_at))::int,999999) from public.whatsapp_management_state where worker_id='83dc82a7-fe56-4f78-96e4-341b48b22351';" 2>/dev/null || true)
 case "$age" in ''|*[!0-9]*) age=999999;; esac
 if [ "$state" = running ] && [ "$age" -gt 180 ]; then
  # A web deployment, unavailable CRM or database is not a dead executor.
  # Do not stop all linked phones while their local panel is responsive.
  if docker exec "$W" node /runtime/supervisor-health-probe.mjs >/dev/null 2>&1; then
   local_failures=0
   echo "CRM heartbeat stale; local executor responsive, preserving all sessions"
   sleep 30; continue
  fi
  local_failures=$((local_failures+1))
  if [ "$local_failures" -lt 3 ]; then sleep 30; continue; fi
 elif [ "$state" = running ]; then
  local_failures=0
 fi
 if [ "$local_failures" -ge 3 ] || [ "$state" = restarting ] || [ "$state" = exited ]; then
  echo "Recovering confirmed unavailable executor; preserving profiles and message journals"
  docker stop -t 30 "$W" >/dev/null || { sleep 60; continue; }
  busy=false
  for cid in $(docker ps -q --filter volume="$V"); do
   if docker inspect "$cid" --format '{{range .Mounts}}{{if .RW}}{{println .Name}}{{end}}{{end}}' | grep -qx "$V"; then busy=true; fi
  done
  if [ "$busy" = true ]; then echo "Recovery blocked: another writer owns session volume"; sleep 60; continue; fi
  image=$(docker inspect "$W" --format '{{.Image}}')
  if docker run --rm --entrypoint node -v "$R:/runtime:ro" -v "$V:/app/output/multichannel-private/whatsapp-session" "$image" --input-type=module -e "import {archiveStoppedLocks} from '/runtime/recover-stopped-locks.mjs'; console.log(JSON.stringify(await archiveStoppedLocks('/app/output/multichannel-private/whatsapp-session',{exclusive:true})));"; then
   docker run --rm --entrypoint cat -v "$R:/runtime:ro" "$image" /runtime/crm-management-resilient.mjs > /tmp/crm-management.mjs
   docker cp /tmp/crm-management.mjs "$W:/app/scripts/multichannel/whatsapp-session/crm-management.mjs"
   if docker run --rm --entrypoint cat -v "$R:/runtime:ro" "$image" /runtime/adapter-resilient.mjs > /tmp/adapter.mjs; then
    docker cp /tmp/adapter.mjs "$W:/app/scripts/multichannel/whatsapp-session/adapter.mjs"
   fi
   docker start "$W" >/dev/null
   local_failures=0
  else echo "Recovery blocked: profile verification failed"; fi
  sleep 300
 else sleep 30
 fi
done
