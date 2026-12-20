import { useCallback, useEffect, useState, useRef } from "react";
import { Monitor, Pause, Play, ShieldCheck } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { supabase } from "@/integrations/supabase/client";

const actions = {
  ping: [
    "Diagnostic ping",
    "Checks whether the bridge responds. No apps open.",
  ],
  luna_status: ["Check LUNA", "Reports only whether LUNA is running."],
  luna_activate: [
    "Activate LUNA",
    "Opens LUNA or brings it to the front. This can interrupt work.",
  ],
};
type Job = {
  id: string;
  agent: string;
  client: string;
  action: keyof typeof actions;
  state: string;
  outcome: string;
  expires: string;
  created: string;
  changed: string;
};
type Grant = { agent: string; client: string; access_mode: string };
type Snapshot = {
  health: string;
  version: string;
  available: boolean;
  paused: boolean;
  paired: boolean;
  seen: string;
  grants: Grant[] | null;
  clients: string[] | null;
  jobs: Job[] | null;
};
type Send = (op: string, args?: Record<string, string>) => void;
const selectStyle = "h-11 w-full rounded-lg border bg-background px-2 text-sm";
function Permission({
  agent,
  current,
  clients,
  send,
}: {
  agent: string;
  current?: Grant;
  clients: string[];
  send: Send;
}) {
  const [mode, setMode] = useState(current?.access_mode ?? "disabled");
  const [client, setClient] = useState(current?.client ?? "");
  return (
    <div className="grid gap-2 border-t pt-3">
      <label className="font-medium">
        {agent}
        <select
          className={selectStyle + " mt-2"}
          disabled={agent === "Grokbot"}
          value={mode}
          onChange={(e) => setMode(e.target.value)}
        >
          <option value="disabled">Disabled</option>
          <option value="read">Read-only</option>
          <option value="apps">Approved app actions</option>
          <option disabled>Supervised control · unavailable</option>
        </select>
      </label>
      {agent === "Grokbot" && (
        <p className="text-xs text-muted-foreground">
          Waiting for a verified connector.
        </p>
      )}
      {mode !== "disabled" && (
        <select
          aria-label={agent + " OAuth client"}
          className={selectStyle}
          value={client}
          onChange={(e) => setClient(e.target.value)}
        >
          <option value="">Choose verified client ID</option>
          {Array.from(
            new Set([...clients, ...(current ? [current.client] : [])]),
          ).map((id) => (
            <option key={id}>{id}</option>
          ))}
        </select>
      )}
      {(mode !== (current?.access_mode ?? "disabled") ||
        client !== (current?.client ?? "")) && (
        <Button
          className="h-11"
          disabled={mode !== "disabled" && !clients.includes(client)}
          onClick={() => {
            if (
              mode === "disabled" ||
              confirm(
                "Allow " +
                  agent +
                  " (" +
                  client +
                  ") " +
                  (mode === "read"
                    ? "to read status?"
                    : "to request a ping, LUNA check or activation for individual review?"),
              )
            )
              send("grant", {
                agent,
                mode,
                client: mode === "disabled" ? "" : client,
              });
          }}
        >
          Save {agent} access
        </Button>
      )}
    </div>
  );
}
export function MacPanel({ data, send }: { data: Snapshot; send: Send }) {
  const [fingerprint, setFingerprint] = useState("");
  const online = data.health === "online";
  const ready = online && data.available && !data.paused;
  const jobs = data.jobs ?? [];
  const active = jobs.filter((j) =>
    ["pending", "approved", "claimed", "executing"].includes(j.state),
  );
  const history = jobs.filter((j) => !active.includes(j));
  return (
    <>
      <Card className="space-y-4 p-4">
        <div className="flex items-center gap-3">
          <Monitor className="h-7 w-7 text-primary" />
          <div className="flex-1">
            <h2 className="font-semibold">Mac Studio</h2>
            <p className="text-xs text-muted-foreground">
              {data.seen
                ? "Last seen " +
                  new Date(data.seen).toLocaleTimeString() +
                  " · v" +
                  data.version
                : "Waiting for first heartbeat"}
            </p>
          </div>
          <span
            className={
              "text-sm font-medium capitalize " +
              (ready ? "text-emerald-600" : "text-amber-600")
            }
          >
            {data.paired ? data.health : "Unpaired"}
          </span>
        </div>
        {data.paired && (
          <>
            <p className="text-sm">
              {data.paused
                ? "Paused · new actions blocked"
                : !online
                  ? "Waiting for a fresh heartbeat"
                  : data.available
                    ? "Session available · approval required"
                    : "Session blocked · check lock or local pause"}
            </p>
            <Button
              className="h-12 w-full"
              variant={data.paused ? "outline" : "destructive"}
              onClick={() => send(data.paused ? "resume" : "pause")}
            >
              {data.paused ? <Play /> : <Pause />}
              {data.paused ? "Resume requests" : "Pause Mac actions"}
            </Button>
            <p className="text-xs text-muted-foreground">
              Pausing cancels open requests. An app already opening can still
              launch. Legacy commands are separate.
            </p>
          </>
        )}
        <details open={!data.paired}>
          <summary className="cursor-pointer py-2 text-sm font-medium">
            {data.paired ? "Manage pairing" : "Pair this Mac"}
          </summary>
          <div className="space-y-2">
            <Input
              type="password"
              autoComplete="off"
              value={fingerprint}
              onChange={(e) => setFingerprint(e.target.value.trim())}
              placeholder="Local pairing fingerprint"
              aria-label="Local pairing fingerprint"
            />
            <Button
              className="h-11"
              disabled={!/^[a-f0-9]{64}$/.test(fingerprint)}
              onClick={() => {
                if (
                  confirm(
                    "Pair this Mac and clear previous grants and open jobs?",
                  )
                ) {
                  send("pair", { fingerprint });
                  setFingerprint("");
                }
              }}
            >
              Pair Mac
            </Button>
            {data.paired && (
              <Button
                variant="ghost"
                className="h-11"
                onClick={() =>
                  confirm("Disconnect this Mac and clear every grant?") &&
                  send("revoke")
                }
              >
                Revoke device
              </Button>
            )}
          </div>
        </details>
      </Card>
      {active.map((j) => (
        <Card key={j.id} className="space-y-3 border-primary/40 p-4">
          <div className="flex justify-between text-sm font-medium">
            <span>
              {j.agent} · {j.state}
            </span>
            <span>Expires {new Date(j.expires).toLocaleTimeString()}</span>
          </div>
          <h3 className="text-lg font-semibold">{actions[j.action][0]}</h3>
          <p className="text-sm">{actions[j.action][1]}</p>
          <p className="text-xs text-muted-foreground">{j.client}</p>
          <div className="flex gap-2">
            {j.state === "pending" && (
              <Button
                className="h-11 flex-1"
                disabled={!ready || Date.parse(j.expires) <= Date.now()}
                onClick={() => send("approve", { id: j.id })}
              >
                Approve once
              </Button>
            )}
            <Button
              className="h-11 flex-1"
              variant="outline"
              onClick={() =>
                send(j.state === "pending" ? "reject" : "cancel", { id: j.id })
              }
            >
              {j.state === "pending" ? "Reject" : "Cancel"}
            </Button>
          </div>
        </Card>
      ))}
      {data.paired && (
        <Card className="space-y-3 p-4">
          <h2 className="flex items-center gap-2 font-semibold">
            <ShieldCheck size={18} />
            Agent permissions
          </h2>
          <p className="text-sm text-muted-foreground">
            Match the ID to your OAuth consent screen. Each app action needs a
            separate approval.
          </p>
          {["ChatGPT", "Claude", "Grokbot"].map((agent) => {
            const current = data.grants?.find((g) => g.agent === agent);
            return (
              <Permission
                key={agent + JSON.stringify(current)}
                agent={agent}
                current={current}
                clients={data.clients ?? []}
                send={send}
              />
            );
          })}
        </Card>
      )}
      <Card className="space-y-3 p-4">
        <h2 className="font-semibold">Recent activity</h2>
        {!history.length && (
          <p className="text-sm text-muted-foreground">No recent actions.</p>
        )}
        {history.map((j) => (
          <div key={j.id} className="border-t pt-3 text-sm">
            <div className="flex justify-between font-medium">
              <span>{actions[j.action][0]}</span>
              <span className={j.state === "failed" ? "text-destructive" : ""}>
                {j.state}
              </span>
            </div>
            <p className="text-muted-foreground">
              {j.agent} · {new Date(j.created).toLocaleString()} ·{" "}
              {Math.round(
                (Date.parse(j.changed) - Date.parse(j.created)) / 1000,
              )}
              s
            </p>
            <p>{j.outcome}</p>
          </div>
        ))}
      </Card>
    </>
  );
}
export default function MacReview() {
  const [data, setData] = useState<Snapshot>();
  const [error, setError] = useState("");
  const seq = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++seq.current;
    const { data, error } = await supabase.functions.invoke("mac-review", {
      body: { op: "dashboard", args: {} },
    });
    if (id === seq.current) setData(error ? undefined : data);
  }, []);
  useEffect(() => {
    void refresh();
    const timer = setInterval(refresh, 5000);
    return () => clearInterval(timer);
  }, [refresh]);
  const send: Send = async (op, args) => {
    setError("");
    const { error } = await supabase.functions.invoke("mac-review", {
      body: { op, args: { device: "studio", ...args } },
    });
    if (error)
      setError(
        "Change unconfirmed. Check connectivity, permissions and request expiry.",
      );
    await refresh();
  };
  return (
    <>
      {error && (
        <p role="alert" className="text-destructive">
          {error}
        </p>
      )}
      {data ? (
        <MacPanel data={data} send={send} />
      ) : (
        <Card className="p-4">
          Mac review unavailable. Retrying…
          <Button
            variant="destructive"
            className="mt-3 h-11 w-full"
            onClick={() => send("pause")}
          >
            Request emergency pause
          </Button>
        </Card>
      )}
    </>
  );
}
