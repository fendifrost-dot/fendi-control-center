alter table public.remote_command_queue add column claim_nonce uuid;
CREATE OR REPLACE FUNCTION public.claim_remote_leased(
  p_device_id uuid,
  p_limit integer,
  p_now timestamptz
)
RETURNS TABLE(
  id uuid,
  command_type text,
  payload jsonb,
  reply_chat_id text,
  source text, claim_nonce uuid
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE remote_command_queue q
  SET status = 'claimed', device_id = p_device_id, claim_nonce = gen_random_uuid(),
      claimed_at = p_now,
      updated_at = p_now
  WHERE q.id IN (
    SELECT q2.id
    FROM remote_command_queue q2
    WHERE EXISTS (SELECT FROM remote_bridge_devices d WHERE d.id=p_device_id AND d.status='active') AND q2.status = 'queued'
      AND q2.expires_at > p_now
      AND (q2.device_id IS NULL OR q2.device_id = p_device_id)
    ORDER BY q2.created_at ASC
    LIMIT GREATEST(1, LEAST(p_limit, 10))
    FOR UPDATE SKIP LOCKED
  )
  RETURNING q.id, q.command_type, q.payload, q.reply_chat_id, q.source, q.claim_nonce;
$$;

revoke all on function public.claim_remote_leased(uuid,integer,timestamptz) from public,anon,authenticated;
grant execute on function public.claim_remote_leased(uuid,integer,timestamptz) to service_role;

-- Reject late legacy receipts even when a device was disabled after polling.
create function public.guard_legacy_receipt() returns trigger language plpgsql
set search_path=pg_catalog,public as $$
begin
  if old.claim_nonce is not null and old.status='claimed' and new.status in ('completed','failed') then
    perform 1 from public.remote_bridge_devices where id=old.device_id and status='active' for share;
    if not found or old.expires_at<=clock_timestamp() then raise exception 'Inactive claim'; end if;
    new.claim_nonce := null;
  end if;
  return new;
end $$;
revoke all on function public.guard_legacy_receipt() from public,anon,authenticated;
create trigger guard_legacy_receipt before update of status on public.remote_command_queue
for each row execute function public.guard_legacy_receipt();
