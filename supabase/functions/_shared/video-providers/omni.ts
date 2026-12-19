/**
 * Gemini Omni 1.2 Flash proxy helpers.
 *
 * AVT posts a Google Interactions body here. Control Center holds `Frost_Gemini`
 * and forwards it only to generativelanguage.googleapis.com. The key is never
 * logged, echoed, or returned.
 *
 * Generate: POST https://generativelanguage.googleapis.com/v1beta/interactions
 * Status:   GET  https://generativelanguage.googleapis.com/v1beta/interactions/{id}
 * File:     GET  a caller-supplied fileUri that must stay on
 *           https://generativelanguage.googleapis.com/v1beta/files/...
 *
 * Paid submits are not retried. A lost or failed Google response may already
 * have been billed.
 */

export const OMNI_MODEL = "gemini-omni-1.2-flash";
export const OMNI_INTERACTIONS_URL =
  "https://generativelanguage.googleapis.com/v1beta/interactions";
export const OMNI_FILE_URI_PREFIX =
  "https://generativelanguage.googleapis.com/v1beta/files/";
export const OMNI_GENERATE_TIMEOUT_MS = 120_000;
export const OMNI_STATUS_TIMEOUT_MS = 120_000;
export const INTERACTION_ID_RE = /^[A-Za-z0-9_.\-]{1,200}$/;

export const omniCorsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, x-client-info, apikey, content-type, x-api-key, x-request-id",
  "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
};

export type OmniAudit = {
  avt_user_id?: string | null;
  avt_project_id?: string | null;
  avt_shot_id?: string | null;
  jobRowId?: string | null;
};

export type OmniLogStart = {
  logId: string | null;
  requestId: string;
  startedAt: number;
};

export type OmniDeps = {
  corsHeaders?: Record<string, string>;
  checkProxyAuth: (req: Request) => { ok: true } | { ok: false; response: Response };
  getApiKey: () => string | undefined;
  fetch: typeof fetch;
  startLog?: (params: {
    provider: "gemini";
    toolName: string;
    audit: {
      avt_user_id?: string | null;
      avt_project_id?: string | null;
      avt_prompt_id?: string | null;
      avt_shot_id?: string | null;
    };
    modelVariant: string | undefined;
    promptText: string;
    extraArgs?: Record<string, unknown>;
  }) => Promise<OmniLogStart>;
  finishLog?: (
    logId: string | null,
    outcome: "succeeded" | "failed",
    details: {
      httpStatus?: number;
      responseJson?: Record<string, unknown>;
      error?: string;
      startedAt: number;
    },
  ) => Promise<boolean>;
};

function cors(deps: OmniDeps): Record<string, string> {
  return deps.corsHeaders ?? omniCorsHeaders;
}

export function omniJson(
  body: Record<string, unknown>,
  status: number,
  deps: OmniDeps,
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...cors(deps), "Content-Type": "application/json" },
  });
}

export function omniError(
  errorCode: string,
  error: string,
  status: number,
  deps: OmniDeps,
  extra: Record<string, unknown> = {},
): Response {
  return omniJson(
    { ok: false, errorCode, error, errorMessage: error, billed: false, ...extra },
    status,
    deps,
  );
}

export function readFrostGemini(getEnv: (name: string) => string | undefined): string | undefined {
  const key = getEnv("Frost_Gemini")?.trim();
  return key ? key : undefined;
}

export function isOmniInteractionId(value: unknown): value is string {
  return typeof value === "string" && INTERACTION_ID_RE.test(value);
}

/** True only for https://generativelanguage.googleapis.com/v1beta/files/... */
export function isAllowedOmniFileUri(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith(OMNI_FILE_URI_PREFIX)) return false;
  if (value.length <= OMNI_FILE_URI_PREFIX.length) return false;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return false;
    if (url.hostname !== "generativelanguage.googleapis.com") return false;
    if (url.username || url.password || url.hash) return false;
    if (url.port && url.port !== "443") return false;
    const path = url.pathname;
    if (!path.startsWith("/v1beta/files/")) return false;
    if (path.includes("..") || path.includes("\\")) return false;
    const decoded = decodeURIComponent(path);
    if (decoded.includes("..") || decoded.includes("\\")) return false;
    return path.length > "/v1beta/files/".length;
  } catch {
    return false;
  }
}

/** Chunked base64 so a large MP4 cannot overflow the call stack. */
export function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export async function readResponseBytes(response: Response): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  if (!reader) {
    return new Uint8Array(await response.arrayBuffer());
  }
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      total += value.byteLength;
    }
  } finally {
    reader.releaseLock();
  }
  const all = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    all.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return all;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function auditFrom(body: Record<string, unknown>): OmniAudit {
  return {
    avt_user_id: typeof body.avt_user_id === "string" ? body.avt_user_id : null,
    avt_project_id: typeof body.avt_project_id === "string" ? body.avt_project_id : null,
    avt_shot_id: typeof body.avt_shot_id === "string" ? body.avt_shot_id : null,
    jobRowId: typeof body.jobRowId === "string" ? body.jobRowId : null,
  };
}

function scrub(text: string, apiKey: string | undefined): string {
  if (!apiKey) return text;
  return text.split(apiKey).join("[redacted]");
}

function googleErrorMessage(payload: unknown, fallback: string, apiKey: string | undefined): string {
  const rec = asRecord(payload);
  const err = rec ? asRecord(rec.error) : null;
  const message = err && typeof err.message === "string" ? err.message : fallback;
  return scrub(message.slice(0, 500), apiKey);
}

async function parseJsonBody(req: Request): Promise<
  { ok: true; body: Record<string, unknown> } | { ok: false; error: string }
> {
  let raw: unknown;
  try {
    raw = await req.json();
  } catch {
    return { ok: false, error: "Request body is not valid JSON." };
  }
  const body = asRecord(raw);
  if (!body) return { ok: false, error: "Request body must be a JSON object." };
  return { ok: true, body };
}

async function fetchWithTimeout(
  fetcher: typeof fetch,
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    return await fetcher(url, { ...init, signal: ctrl.signal, redirect: "error" });
  } finally {
    clearTimeout(timer);
  }
}

function missingKeyResponse(deps: OmniDeps): Response {
  return omniError(
    "PROVIDER_KEY_NOT_CONFIGURED",
    "Frost_Gemini is not configured in Control Center.",
    503,
    deps,
  );
}

export async function handleOmniGenerate(req: Request, deps: OmniDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(deps) });
  if (req.method !== "POST") return omniError("INVALID_INPUT", "Method must be POST.", 405, deps);

  const auth = deps.checkProxyAuth(req);
  if (!auth.ok) return auth.response;

  const parsed = await parseJsonBody(req);
  if (!parsed.ok) return omniError("INVALID_INPUT", parsed.error, 400, deps);
  const envelope = parsed.body;
  const apiKey = deps.getApiKey();

  if (envelope.dryRun === true) {
    return omniJson(
      {
        ok: true,
        dryRun: true,
        billed: false,
        keyConfigured: Boolean(apiKey),
        keyMissing: apiKey ? [] : ["Frost_Gemini"],
      },
      200,
      deps,
    );
  }

  const googleBody = asRecord(envelope.body);
  if (!googleBody) {
    return omniError("INVALID_INPUT", "body must be a JSON object.", 400, deps);
  }
  if (googleBody.model !== OMNI_MODEL) {
    return omniError(
      "INVALID_INPUT",
      `body.model must be "${OMNI_MODEL}". Other model ids are refused and never rewritten.`,
      400,
      deps,
    );
  }

  if (!apiKey) return missingKeyResponse(deps);

  const audit = auditFrom(envelope);
  const log = deps.startLog
    ? await deps.startLog({
      provider: "gemini",
      toolName: "video_provider.omni.generate",
      audit: {
        avt_user_id: audit.avt_user_id ?? null,
        avt_project_id: audit.avt_project_id ?? null,
        avt_shot_id: audit.avt_shot_id ?? null,
      },
      modelVariant: OMNI_MODEL,
      promptText: OMNI_MODEL,
      extraArgs: { jobRowId: audit.jobRowId ?? null },
    })
    : { logId: null, requestId: "", startedAt: Date.now() };

  let upstreamStatus = 0;
  let upstreamText = "";
  let upstream: Record<string, unknown> = {};
  try {
    const resp = await fetchWithTimeout(
      deps.fetch,
      OMNI_INTERACTIONS_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-goog-api-key": apiKey,
        },
        body: JSON.stringify(googleBody),
      },
      OMNI_GENERATE_TIMEOUT_MS,
    );
    upstreamStatus = resp.status;
    upstreamText = await resp.text();
    try {
      const parsedUpstream = upstreamText ? JSON.parse(upstreamText) : {};
      upstream = asRecord(parsedUpstream) ?? { raw: upstreamText.slice(0, 500) };
    } catch {
      upstream = { raw: upstreamText.slice(0, 500) };
    }
    if (!resp.ok) {
      const message = googleErrorMessage(upstream, upstreamText.slice(0, 500) || "unknown", apiKey);
      await deps.finishLog?.(log.logId, "failed", {
        httpStatus: resp.status,
        error: message,
        startedAt: log.startedAt,
      });
      return omniError(
        resp.status === 401 || resp.status === 403 ? "UNAUTHORISED" : "PROVIDER_API_ERROR",
        message,
        resp.status >= 400 && resp.status < 600 ? resp.status : 502,
        deps,
        { providerStatus: resp.status, billed: "unknown" },
      );
    }
  } catch (err) {
    const message = scrub(err instanceof Error ? err.message : String(err), apiKey);
    await deps.finishLog?.(log.logId, "failed", {
      httpStatus: 502,
      error: message,
      startedAt: log.startedAt,
    });
    return omniError("PROVIDER_API_ERROR", message, 502, deps, { billed: "unknown" });
  }

  const interactionId = typeof upstream.id === "string" ? upstream.id : "";
  if (!interactionId) {
    await deps.finishLog?.(log.logId, "failed", {
      httpStatus: upstreamStatus,
      error: "Google returned no interaction id",
      startedAt: log.startedAt,
    });
    return omniError(
      "PROVIDER_API_ERROR",
      "Google returned no interaction id.",
      502,
      deps,
      { billed: "unknown" },
    );
  }

  const status = typeof upstream.status === "string" ? upstream.status : "in_progress";
  const responseEnvelope = {
    ok: true,
    interactionId,
    jobId: `gemini-omni:${interactionId}`,
    status,
    interaction: upstream,
  };

  await deps.finishLog?.(log.logId, "succeeded", {
    httpStatus: upstreamStatus,
    responseJson: {
      interactionId,
      jobId: responseEnvelope.jobId,
      status,
    },
    startedAt: log.startedAt,
  });

  return omniJson(responseEnvelope, 200, deps);
}

export async function handleOmniStatus(req: Request, deps: OmniDeps): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { headers: cors(deps) });
  if (req.method !== "POST") return omniError("INVALID_INPUT", "Method must be POST.", 405, deps);

  const auth = deps.checkProxyAuth(req);
  if (!auth.ok) return auth.response;

  const apiKey = deps.getApiKey();
  if (!apiKey) return missingKeyResponse(deps);

  const parsed = await parseJsonBody(req);
  if (!parsed.ok) return omniError("INVALID_INPUT", parsed.error, 400, deps);
  const envelope = parsed.body;

  if (typeof envelope.interactionId === "string") {
    if (!isOmniInteractionId(envelope.interactionId)) {
      return omniError(
        "INVALID_INPUT",
        "interactionId must match /^[A-Za-z0-9_.\\-]{1,200}$/.",
        400,
        deps,
      );
    }
    const url = `${OMNI_INTERACTIONS_URL}/${encodeURIComponent(envelope.interactionId)}`;
    try {
      const resp = await fetchWithTimeout(
        deps.fetch,
        url,
        { method: "GET", headers: { "x-goog-api-key": apiKey } },
        OMNI_STATUS_TIMEOUT_MS,
      );
      const text = await resp.text();
      let upstream: unknown = {};
      try {
        upstream = text ? JSON.parse(text) : {};
      } catch {
        upstream = { raw: text.slice(0, 500) };
      }
      if (!resp.ok) {
        const message = googleErrorMessage(upstream, text.slice(0, 500) || "unknown", apiKey);
        return omniError(
          resp.status === 401 || resp.status === 403 ? "UNAUTHORISED" : "PROVIDER_API_ERROR",
          message,
          resp.status >= 400 && resp.status < 600 ? resp.status : 502,
          deps,
          { providerStatus: resp.status },
        );
      }
      return omniJson({ ok: true, interaction: upstream }, 200, deps);
    } catch (err) {
      const message = scrub(err instanceof Error ? err.message : String(err), apiKey);
      return omniError("PROVIDER_API_ERROR", message, 502, deps);
    }
  }

  if (typeof envelope.fileUri === "string") {
    if (!isAllowedOmniFileUri(envelope.fileUri)) {
      return omniError(
        "INVALID_INPUT",
        "fileUri must be https://generativelanguage.googleapis.com/v1beta/files/...",
        400,
        deps,
      );
    }
    try {
      const resp = await fetchWithTimeout(
        deps.fetch,
        envelope.fileUri,
        { method: "GET", headers: { "x-goog-api-key": apiKey } },
        OMNI_STATUS_TIMEOUT_MS,
      );
      if (!resp.ok) {
        const text = await resp.text();
        let payload: unknown = {};
        try {
          payload = text ? JSON.parse(text) : {};
        } catch {
          payload = { raw: text.slice(0, 500) };
        }
        const message = googleErrorMessage(payload, text.slice(0, 500) || "unknown", apiKey);
        return omniError(
          resp.status === 401 || resp.status === 403 ? "UNAUTHORISED" : "PROVIDER_API_ERROR",
          message,
          resp.status >= 400 && resp.status < 600 ? resp.status : 502,
          deps,
          { providerStatus: resp.status },
        );
      }
      const bytes = await readResponseBytes(resp);
      const mimeType = resp.headers.get("content-type") ?? "video/mp4";
      return omniJson(
        { ok: true, base64: bytesToBase64(bytes), mimeType },
        200,
        deps,
      );
    } catch (err) {
      const message = scrub(err instanceof Error ? err.message : String(err), apiKey);
      return omniError("PROVIDER_API_ERROR", message, 502, deps);
    }
  }

  return omniError(
    "INVALID_INPUT",
    "Provide interactionId or fileUri.",
    400,
    deps,
  );
}
