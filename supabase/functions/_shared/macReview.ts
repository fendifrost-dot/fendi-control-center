import type { SupabaseClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
import { sha256Hex } from "./ccMcpOauth.ts";

const uuid = {
  type: "string",
  pattern: "^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$",
};
const target = { device: { type: "string", enum: ["studio"] } };
const job = { ...target, id: uuid };
const claim = { ...job, lease: uuid };
const choices = (...values: string[]) => ({ type: "string", enum: values });
const mcp = {
  mac_status: target,
  mac_job_status: job,
  mac_request_action: {
    ...target,
    request: uuid,
    action: choices("ping", "luna_status", "luna_activate"),
  },
  mac_cancel_job: job,
};
const owner = {
  dashboard: {},
  pair: {
    ...target,
    fingerprint: { type: "string", pattern: "^[a-f0-9]{64}$" },
  },
  revoke: target,
  pause: target,
  resume: target,
  approve: job,
  reject: job,
  cancel: job,
  grant: {
    ...target,
    agent: choices("ChatGPT", "Claude", "Grokbot"),
    mode: choices("disabled", "read", "apps"),
    client: { type: "string", pattern: "^(cc-mcp-[a-zA-Z0-9_-]{8,64})?$" },
  },
};
const device = {
  poll: { ...target, available: { type: "boolean" }, version: choices("1.0") },
  begin: claim,
  complete: {
    ...claim,
    outcome: choices(
      "pong",
      "activated",
      "running",
      "closed",
      "absent",
      "blocked",
      "failed",
    ),
  },
};
type Field = { type: string; enum?: string[]; pattern?: string };
const schemas: Record<string, Record<string, Record<string, Field>>> = {
  mcp,
  owner,
  device,
};
export function valid(kind: string, op: string, args: unknown): boolean {
  if (
    !Object.hasOwn(schemas, kind) || !Object.hasOwn(schemas[kind], op) ||
    !args || typeof args !== "object" || Array.isArray(args)
  ) return false;
  const fields = schemas[kind][op];
  return Object.keys(fields).length === Object.keys(args).length &&
    Object.entries(fields).every(([k, f]) => {
      const v = (args as Record<string, unknown>)[k];
      return Object.hasOwn(args, k) && typeof v === f.type &&
        (typeof v !== "string" ||
          (v.length <= 80 && (!f.enum || f.enum.includes(v)) &&
            (!f.pattern || new RegExp(f.pattern).test(v))));
    });
}
const descriptions = [
  "Read coarse Mac Studio availability.",
  "Check your own request. Only completed means success.",
  "Ask the owner for one action. Use a fresh UUID per intent and reuse it for retries. Activation brings LUNA forward.",
  "Cancel your outstanding request. Cannot undo an action already started.",
];
export async function macMcp(
  sb: SupabaseClient,
  authorization: string,
  op: string,
  args: unknown,
) {
  const discover = op === "discover";
  if (!discover && !valid("mcp", op, args)) return null;
  const principal = await sha256Hex(authorization.slice(7).trim());
  const { data, error } = await sb.rpc("mac_transition", {
    kind: "mcp",
    principal,
    op,
    args,
  });
  if (!discover) return error ? null : data;
  if (!data?.mode || error) return [];
  return Object.entries(mcp).map(([name, properties], i) => ({
    name,
    description: descriptions[i],
    inputSchema: {
      type: "object",
      additionalProperties: false,
      properties,
      required: Object.keys(properties),
    },
  })).slice(0, data.mode === "apps" ? 4 : 2);
}
