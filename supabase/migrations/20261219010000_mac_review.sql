-- One locked row serializes all transitions, including revocation and dispatch.
create schema mac_review;
revoke all on schema mac_review from public, anon, authenticated;
create table mac_review.station (
  singleton boolean primary key default true check(singleton),
  fingerprint text, paused boolean not null default true,
  seen timestamptz, available boolean default false, version text
);
insert into mac_review.station default values;
create table mac_review.permissions (
  agent text primary key check(agent in ('ChatGPT','Claude','Grokbot')),
  client text unique not null, access_mode text not null check(access_mode in ('read','apps'))
);
create table mac_review.jobs (
  id uuid primary key default gen_random_uuid(), client text not null, agent text not null,
  issuer text not null, request_id uuid not null, policy int not null default 1,
  action text not null check(action in ('ping','luna_status','luna_activate')),
  state text not null default 'pending', created timestamptz default now(),
  expires timestamptz default now()+interval '2 minutes', changed timestamptz default now(),
  lease uuid, deadline timestamptz, outcome text, unique(client,request_id)
);
create table mac_review.audit (
  at_time timestamptz default now(), actor text, job uuid, event text, reason text
);
create function mac_review.record_change() returns trigger language plpgsql as $$
begin
  insert into mac_review.audit(actor,job,event,reason)
    values(new.client,new.id,new.state,new.outcome);
  return new;
end $$;
create trigger job_log after insert or update on mac_review.jobs
for each row execute function mac_review.record_change();

create function public.mac_transition(kind text, principal text, op text, args jsonb)
returns jsonb language plpgsql security definer set search_path=pg_catalog,mac_review as $$
declare
  s station; j jobs; g permissions; t timestamptz;
  cid text; a text := args->>'agent'; mode text := args->>'mode';
  result text := args->>'outcome'; info jsonb; is_owner boolean := kind='owner';
begin
  select * into strict s from station for update;
  t := clock_timestamp();
  if kind='owner' then
    if not exists(select from public.control_center_owners where user_id=principal::uuid)
      then return null; end if;
  elsif kind='device' then
    if s.fingerprint is null or principal is distinct from s.fingerprint then return null; end if;
  elsif kind='mcp' then
    select p.* into g from permissions p join public.cc_mcp_oauth_tokens b on b.client_id=p.client
      join public.control_center_owners o on o.user_id=b.authorized_by_user_id
      where b.token_hash=principal and b.revoked_at is null and b.expires_at>t;
    if not found or s.fingerprint is null then return null; end if;
    cid := g.client;
    if op='discover' then return jsonb_build_object('mode',g.access_mode); end if;
    if g.access_mode='read' and op not in ('mac_status','mac_job_status') then return null; end if;
  else return null;
  end if;
  if op <> 'dashboard' and args->>'device' is distinct from 'studio' then return null; end if;

  update jobs set state='expired', changed=t, outcome=case when lease is null then 'timeout' else 'unknown' end
    where state in ('pending','approved','claimed','executing') and least(deadline,expires)<=t;
  if op in ('dashboard','poll') then
    delete from jobs where created<t-interval '7 days';
    delete from audit where at_time<t-interval '30 days';
  end if;
  info := jsonb_build_object('device','studio','paired',s.fingerprint is not null,'paused',s.paused,
    'seen',s.seen,'available',s.available,'version',s.version,
    'health',case when s.seen>t-interval '15 seconds' then 'online'
      when s.seen>t-interval '60 seconds' then 'stale' else 'offline' end);
  if is_owner and op='dashboard' then
    return info || jsonb_build_object('grants',(select jsonb_agg(p) from permissions p),
      'clients',(select jsonb_agg(distinct client_id) from public.cc_mcp_oauth_tokens
        where authorized_by_user_id=principal::uuid and revoked_at is null and expires_at>t),
      'jobs',(select jsonb_agg(r) from (select id,agent,client,state,created,changed,expires,action,outcome
        from jobs order by (state in ('pending','approved','claimed','executing')) desc, created desc limit 40) r));
  elsif is_owner and op in ('pair','revoke','pause','resume','grant') then
    if op in ('pair','revoke') then
      update station set fingerprint=case when op='pair' then args->>'fingerprint' end,
        paused=true, available=false, seen=null, version=null;
      delete from permissions;
    elsif op='grant' then
      if s.fingerprint is null then return null; end if;
      if mode<>'disabled' and not exists(select from public.cc_mcp_oauth_tokens
        where authorized_by_user_id=principal::uuid and client_id=args->>'client'
        and revoked_at is null and expires_at>t) then return null; end if;
      -- Only accept a registration wholly bound to the selected provider.
      -- Local inspector and mixed-provider callbacks cannot acquire Mac grants.
      if mode<>'disabled' and not exists (
        select from public.cc_mcp_oauth_clients c where c.client_id=args->>'client'
        and cardinality(c.redirect_uris)>0 and not exists (
          select from unnest(c.redirect_uris) uri where not coalesce(case a
            when 'ChatGPT' then uri ~ '^https://(www[.])?(chatgpt[.]com|chat[.]openai[.]com)/'
            when 'Claude' then uri ~ '^https://(www[.])?claude[.](ai|com)/'
            else false end,false)
        )
      ) then return null; end if;
      delete from permissions where agent=a;
      if mode<>'disabled' then insert into permissions values(a,args->>'client',mode); end if;
    else update station set paused=(op='pause');
    end if;
    if op<>'resume' then
      update jobs set state='cancelled',changed=t,outcome=op
        where state in ('pending','approved','claimed','executing') and (op<>'grant' or agent=a);
    end if;
    insert into audit(actor,event,reason) values(principal,op,concat_ws('/',a,mode,args->>'client'));
    return '{"ok":true}';
  elsif kind='mcp' and op='mac_status' then
    return info || jsonb_build_object('mode',g.access_mode);
  elsif kind='mcp' and op='mac_request_action' then
    select * into j from jobs where client=cid and request_id=(args->>'request')::uuid;
    if found then
      if j.action is distinct from args->>'action' then return null; end if;
    else
      if s.paused or info->>'health'<>'online' or not s.available or
        (select count(*) from jobs where state='pending' and client=cid)>=5 then return null; end if;
      insert into jobs(client,agent,issuer,request_id,action)
        values(cid,g.agent,principal,(args->>'request')::uuid,args->>'action') returning * into j;
    end if;
  elsif kind='device' and op='poll' then
    update station set seen=t, available=(args->>'available')::boolean,version=args->>'version';
    if s.paused or not (args->>'available')::boolean or exists(
      select from jobs where deadline>t and state in ('claimed','executing','cancelled'))
      then return '{}'; end if;
    select * into j from jobs where state='approved' order by created limit 1;
    if not found then return '{}'; end if;
    update jobs set state='claimed',changed=t,lease=gen_random_uuid(),
      deadline=least(expires,t+interval '25 seconds') where id=j.id returning * into j;
    return jsonb_build_object('id',j.id,'lease',j.lease,'action',j.action,'policy',j.policy,
      'device','studio','until',floor(extract(epoch from j.deadline))::bigint);
  else
    select * into j from jobs where id=(args->>'id')::uuid;
    if not found or (kind='mcp' and j.client<>cid) then return null; end if;
    if (is_owner and op in ('approve','reject','cancel')) or (kind='mcp' and op='mac_cancel_job') then
      if j.state not in ('pending','approved','claimed','executing') or
         (op in ('approve','reject') and j.state<>'pending') then return null; end if;
      if op='approve' and (s.paused or info->>'health'<>'online' or not s.available) then return null; end if;
      update jobs set state=case op when 'approve' then 'approved' when 'reject' then 'rejected' else 'cancelled' end,
        changed=t where id=j.id returning * into j;
      insert into audit(actor,job,event) values(coalesce(cid,principal),j.id,op);
    elsif kind='device' and op in ('begin','complete') then
      if s.paused or j.lease is null or j.lease is distinct from (args->>'lease')::uuid
        or j.deadline<=t or j.policy<>1 or not exists(
          select from permissions p join public.cc_mcp_oauth_tokens b on b.client_id=p.client
          join public.control_center_owners o on o.user_id=b.authorized_by_user_id
          where p.client=j.client and p.access_mode='apps' and b.token_hash=j.issuer
            and b.revoked_at is null and b.expires_at>t) then return null; end if;
      if op='begin' and j.state='claimed' and info->>'health'='online' and s.available then
        update jobs set state='executing',changed=t where id=j.id;
        return jsonb_build_object('action',j.action);
      elsif op='complete' and j.state='executing' then
        if result not in ('blocked','failed','absent') and not (
          (j.action='ping' and result='pong') or
          (j.action='luna_status' and result in ('running','closed')) or
          (j.action='luna_activate' and result='activated')
        ) then return null; end if;
        update jobs set state=case when result in ('pong','running','closed','activated')
          then 'completed' else 'failed' end, outcome=result,changed=t where id=j.id;
        return '{"ok":true}';
      elsif op='complete' and j.state in ('completed','failed') and result=j.outcome then return '{"ok":true}';
      else return null;
      end if;
    elsif kind<>'mcp' or op<>'mac_job_status' then return null;
    end if;
  end if;
  return jsonb_build_object('id',j.id,'state',j.state,'expires',j.expires,'outcome',j.outcome);
end $$;
revoke all on function public.mac_transition(text,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.mac_transition(text,text,text,jsonb) to service_role;
