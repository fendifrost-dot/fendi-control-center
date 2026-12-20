import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { authorizeOwnerSession, sha256Hex } from "../_shared/ccMcpOauth.ts";
import { valid } from "../_shared/macReview.ts";
const headers = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, x-client-info, content-type",
  "Cache-Control": "no-store",
};
Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers });
  const deny = () =>
    Response.json({ error: "Unavailable or not authorized" }, {
      status: 403,
      headers,
    });
  try {
    if (req.method !== "POST") return deny();
    const raw = await req.text();
    if (raw.length > 1024) return deny();
    const body = JSON.parse(raw);
    const { op, args } = body;
    if (typeof op !== "string" || Object.keys(body).length !== 2) return deny();
    const sb = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );
    const auth = req.headers.get("authorization");
    const key = /^Mac ([a-f0-9]{64})$/.exec(auth ?? "");
    const kind = key ? "device" : "owner";
    if (!valid(kind, op, args)) return deny();
    const user = key ? null : await authorizeOwnerSession(sb, auth);
    const principal = key
      ? await sha256Hex(key[1])
      : user?.ok
      ? user.userId
      : null;
    if (!principal) return deny();
    const { data, error } = await sb.rpc("mac_transition", {
      kind,
      principal,
      op,
      args,
    });
    return error || !data ? deny() : Response.json(data, { headers });
  } catch {
    return deny();
  }
});
