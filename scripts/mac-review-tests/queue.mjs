import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import test from "node:test";
test("Mac queue lifecycle with real PostgreSQL roles and synthetic principals", async () => {
  const db = new PGlite();
  const uid = crypto.randomUUID();
  await db.exec(`create role anon;create role authenticated;create role service_role;
create table public.control_center_owners(user_id uuid);
insert into control_center_owners values ('${uid}');
create table public.cc_mcp_oauth_clients(client_id text,redirect_uris text[]);
insert into cc_mcp_oauth_clients values ('A',array['https://chatgpt.com/connector_platform_oauth_redirect']),('B',array['https://claude.ai/callback']),('C',array['http://localhost:8000/']);
create table public.cc_mcp_oauth_tokens(token_hash text,client_id text,authorized_by_user_id uuid,expires_at timestamptz,revoked_at timestamptz);
insert into cc_mcp_oauth_tokens select x,x,'${uid}',now()+interval '1 hour',null from unnest(array['A','B','C']) x;`);
  const migration = (name) =>
    readFileSync(
      new URL("../../supabase/migrations/" + name + ".sql", import.meta.url),
      "utf8",
    );
  await db.exec(migration("20261219010000_mac_review"));
  for (const role of ["anon", "authenticated"]) {
    await db.exec("set role " + role);
    await assert.rejects(
      db.query("select public.mac_transition('owner',$1,'dashboard','{}')", [
        uid,
      ]),
      /permission denied/,
    );
    await assert.rejects(
      db.query("select * from mac_review.jobs"),
      /permission denied/,
    );
    await db.exec("reset role");
  }
  const call =
    (kind, key) =>
    (op, args = {}) =>
      db
        .query("select public.mac_transition($1,$2,$3,$4) v", [
          kind,
          key,
          op,
          JSON.stringify({ device: "studio", ...args }),
        ])
        .then((r) => r.rows[0].v);
  const owner = call("owner", uid),
    a = call("mcp", "A"),
    b = call("mcp", "B"),
    d = call("device", "fixture");
  const poll = () => d("poll", { available: true, version: "1.0" });
  assert.equal(await call("owner", crypto.randomUUID())("dashboard"), null);
  assert.equal(await poll(), null);
  await owner("pair", { fingerprint: "fixture" });
  await owner("resume");
  await poll();
  assert.equal(await a("mac_status"), null);
  await owner("grant", { agent: "ChatGPT", client: "A", mode: "apps" });
  await owner("grant", { agent: "Claude", client: "B", mode: "read" });
  assert.equal(
    await owner("grant", { agent: "ChatGPT", client: "C", mode: "apps" }),
    null,
  );
  assert.equal(
    await owner("grant", { agent: "Grokbot", client: "A", mode: "apps" }),
    null,
  );
  const request = () => ({ action: "ping", request: crypto.randomUUID() });
  const input = request(),
    make = () => a("mac_request_action", request());
  assert.equal(await b("mac_request_action", input), null);
  assert.equal(
    await a("mac_request_action", { ...input, device: "wrong" }),
    null,
  );
  const { id } = await a("mac_request_action", input);
  assert.equal((await a("mac_request_action", input)).id, id);
  assert.equal(
    await a("mac_request_action", { ...input, action: "luna_status" }),
    null,
  );
  assert.equal(await b("mac_job_status", { id }), null);
  assert.deepEqual(await poll(), {});
  await owner("approve", { id });
  assert.equal(
    await call("device", "wrong")("poll", { available: true }),
    null,
  );
  const claim = await poll();
  assert.equal(claim.id, id);
  assert.deepEqual(await poll(), {});
  assert.equal(await d("begin", { id, lease: crypto.randomUUID() }), null);
  assert.deepEqual(await d("begin", claim), { action: "ping" });
  assert.equal(await d("begin", claim), null);
  const result = { ...claim, outcome: "pong" };
  assert.equal(await call("device", "wrong")("complete", result), null);
  assert.equal(await d("complete", { ...result, outcome: "activated" }), null);
  assert.ok(await d("complete", result));
  assert.ok(await d("complete", result));
  assert.equal((await a("mac_job_status", { id })).state, "completed");
  for (const event of [
    "timeout",
    "cancel",
    "pause",
    "revocation",
    "expiredToken",
    "grant",
  ]) {
    const job = await make();
    await owner("approve", job);
    const c = await poll();
    if (event === "timeout")
      await db.exec(
        "update mac_review.jobs set deadline=now() where state='claimed'",
      );
    if (event === "cancel") await a("mac_cancel_job", job);
    if (event === "pause") await owner("pause");
    if (event === "revocation")
      await db.exec("update cc_mcp_oauth_tokens set revoked_at=now()");
    if (event === "expiredToken")
      await db.exec("update cc_mcp_oauth_tokens set expires_at=now()");
    if (event === "grant")
      await owner("grant", { agent: "ChatGPT", mode: "disabled" });
    assert.equal(await d("begin", c), null, event);
    assert.deepEqual(await poll(), {});
    await db.exec(
      "update cc_mcp_oauth_tokens set revoked_at=null, expires_at=now()+interval '1 hour'; update mac_review.jobs set deadline=now() where deadline is not null",
    );
    await owner("resume");
  }
  await owner("grant", { agent: "ChatGPT", mode: "apps", client: "A" });
  await db.exec(
    "update mac_review.station set seen=now()-interval '20 seconds'",
  );
  assert.equal(await make(), null);
  await d("poll", { available: false, version: "1.0" });
  assert.equal(await make(), null);
  await poll();
  const last = await make();
  await db.exec(
    "update mac_review.jobs set expires=now() where state='pending'",
  );
  assert.equal(await owner("approve", last), null);
  await owner("revoke");
  assert.equal(await poll(), null);
  assert.equal(await a("mac_status"), null);
  await db.exec(`create table public.remote_bridge_devices(id uuid,status text);
create table public.remote_command_queue(id uuid default gen_random_uuid(),device_id uuid,command_type text,payload jsonb,reply_chat_id text,source text,status text,claimed_at timestamptz,updated_at timestamptz,created_at timestamptz,expires_at timestamptz);
insert into remote_bridge_devices values ('${uid}','active');
insert into remote_command_queue(status,expires_at) values('queued',now()+interval '1 hour');`);
  await db.exec(migration("20261219020000_legacy_claim"));
  const legacy = (id) =>
    db.query("select * from claim_remote_leased($1,1,now())", [id]);
  assert.equal((await legacy(crypto.randomUUID())).rows.length, 0);
  assert.ok((await legacy(uid)).rows[0].claim_nonce);
  assert.equal((await legacy(uid)).rows.length, 0);
  await db.exec("update remote_bridge_devices set status='revoked'");
  await assert.rejects(
    db.exec("update remote_command_queue set status='completed'"),
    /Inactive claim/,
  );
  await db.close();
});
