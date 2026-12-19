// @vitest-environment node
import { describe, expect, it, vi } from "vitest";
import {
  OMNI_INTERACTIONS_URL,
  OMNI_MODEL,
  bytesToBase64,
  handleOmniGenerate,
  handleOmniStatus,
  isAllowedOmniFileUri,
  type OmniDeps,
} from "./omni.ts";

const GEMINI_KEY = "frost-gemini-secret";
const FILE_URI =
  "https://generativelanguage.googleapis.com/v1beta/files/abc123:download?alt=media";

function authOk() {
  return { ok: true as const };
}

function makeDeps(over: Partial<OmniDeps> = {}): OmniDeps {
  return {
    checkProxyAuth: authOk,
    getApiKey: () => GEMINI_KEY,
    fetch: vi.fn(),
    startLog: vi.fn(async () => ({
      logId: "log-1",
      requestId: "req-1",
      startedAt: Date.now(),
    })),
    finishLog: vi.fn(async () => true),
    ...over,
  };
}

function post(path: string, body: unknown): Request {
  return new Request(`https://cc.example/${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "proxy-secret" },
    body: JSON.stringify(body),
  });
}

async function jsonOf(resp: Response): Promise<Record<string, unknown>> {
  return JSON.parse(await resp.text()) as Record<string, unknown>;
}

describe("omni generate proxy", () => {
  it("dryRun reports keyConfigured without calling Google", async () => {
    const deps = makeDeps();
    const resp = await handleOmniGenerate(post("generate", { dryRun: true }), deps);
    expect(resp.status).toBe(200);
    expect(await jsonOf(resp)).toEqual({
      ok: true,
      dryRun: true,
      billed: false,
      keyConfigured: true,
      keyMissing: [],
    });
    expect(deps.fetch).not.toHaveBeenCalled();
    expect(deps.startLog).not.toHaveBeenCalled();
  });

  it("dryRun reports a missing Frost_Gemini without calling Google", async () => {
    const deps = makeDeps({ getApiKey: () => undefined });
    const resp = await handleOmniGenerate(post("generate", { dryRun: true }), deps);
    expect(resp.status).toBe(200);
    expect(await jsonOf(resp)).toEqual({
      ok: true,
      dryRun: true,
      billed: false,
      keyConfigured: false,
      keyMissing: ["Frost_Gemini"],
    });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("live submit without Frost_Gemini returns 503 and does not call Google", async () => {
    const deps = makeDeps({ getApiKey: () => undefined });
    const resp = await handleOmniGenerate(
      post("generate", { body: { model: OMNI_MODEL, input: "a cat" } }),
      deps,
    );
    expect(resp.status).toBe(503);
    expect(await jsonOf(resp)).toMatchObject({
      ok: false,
      errorCode: "PROVIDER_KEY_NOT_CONFIGURED",
      error: "Frost_Gemini is not configured in Control Center.",
      billed: false,
    });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("refuses any model id other than gemini-omni-1.2-flash and never rewrites it", async () => {
    const deps = makeDeps();
    for (const model of ["gemini-omni-1.1-flash", "veo-3.1-generate-preview", "latest", ""]) {
      const resp = await handleOmniGenerate(
        post("generate", { body: { model, input: "a cat" } }),
        deps,
      );
      expect(resp.status, model).toBe(400);
      const json = await jsonOf(resp);
      expect(json.ok).toBe(false);
      expect(String(json.error)).toContain(OMNI_MODEL);
    }
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("submits the body once to Google and returns the interaction envelope", async () => {
    const upstream = { id: "v1_abc", status: "in_progress", object: "interaction" };
    const fetcher = vi.fn().mockResolvedValue(Response.json(upstream));
    const deps = makeDeps({ fetch: fetcher });
    const googleBody = { model: OMNI_MODEL, input: "a marble rolling", background: true };
    const resp = await handleOmniGenerate(
      post("generate", {
        body: googleBody,
        avt_user_id: "user-1",
        avt_project_id: "proj-1",
        avt_shot_id: "shot-1",
        jobRowId: "job-1",
      }),
      deps,
    );
    expect(resp.status).toBe(200);
    expect(await jsonOf(resp)).toEqual({
      ok: true,
      interactionId: "v1_abc",
      jobId: "gemini-omni:v1_abc",
      status: "in_progress",
      interaction: upstream,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(OMNI_INTERACTIONS_URL);
    const init = fetcher.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("POST");
    expect(init.headers).toMatchObject({
      "Content-Type": "application/json",
      "x-goog-api-key": GEMINI_KEY,
    });
    expect(JSON.parse(String(init.body))).toEqual(googleBody);
    expect(deps.startLog).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "gemini",
        toolName: "video_provider.omni.generate",
        audit: {
          avt_user_id: "user-1",
          avt_project_id: "proj-1",
          avt_shot_id: "shot-1",
        },
      }),
    );
    expect(JSON.stringify((deps.finishLog as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(GEMINI_KEY);
    expect(JSON.stringify((deps.startLog as ReturnType<typeof vi.fn>).mock.calls)).not.toContain(GEMINI_KEY);
  });

  it("returns Google's error status and does not retry a billed submit", async () => {
    const fetcher = vi.fn().mockResolvedValue(
      Response.json({ error: { message: "quota exceeded" } }, { status: 429 }),
    );
    const deps = makeDeps({ fetch: fetcher });
    const resp = await handleOmniGenerate(
      post("generate", { body: { model: OMNI_MODEL, input: "a cat" } }),
      deps,
    );
    expect(resp.status).toBe(429);
    expect(await jsonOf(resp)).toMatchObject({
      ok: false,
      error: "quota exceeded",
      providerStatus: 429,
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(deps.finishLog).toHaveBeenCalledWith(
      "log-1",
      "failed",
      expect.objectContaining({ httpStatus: 429, error: "quota exceeded" }),
    );
  });
});

describe("omni status proxy", () => {
  it("missing Frost_Gemini returns 503", async () => {
    const deps = makeDeps({ getApiKey: () => undefined });
    const resp = await handleOmniStatus(post("status", { interactionId: "v1_abc" }), deps);
    expect(resp.status).toBe(503);
    expect(await jsonOf(resp)).toMatchObject({
      ok: false,
      errorCode: "PROVIDER_KEY_NOT_CONFIGURED",
    });
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("polls GET /interactions/{id} and returns the upstream interaction", async () => {
    const upstream = { id: "v1_abc", status: "completed" };
    const fetcher = vi.fn().mockResolvedValue(Response.json(upstream));
    const deps = makeDeps({ fetch: fetcher });
    const resp = await handleOmniStatus(post("status", { interactionId: "v1_abc" }), deps);
    expect(resp.status).toBe(200);
    expect(await jsonOf(resp)).toEqual({ ok: true, interaction: upstream });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe(`${OMNI_INTERACTIONS_URL}/v1_abc`);
    const init = fetcher.mock.calls[0][1] as RequestInit;
    expect(init.method).toBe("GET");
    expect(init.headers).toMatchObject({ "x-goog-api-key": GEMINI_KEY });
  });

  it("rejects a malformed interactionId before calling Google", async () => {
    const deps = makeDeps();
    const resp = await handleOmniStatus(
      post("status", { interactionId: "../secret" }),
      deps,
    );
    expect(resp.status).toBe(400);
    expect(deps.fetch).not.toHaveBeenCalled();
  });

  it("downloads an allowed fileUri and returns chunk-safe base64", async () => {
    const bytes = new Uint8Array(70_000);
    for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31) & 0xff;
    const fetcher = vi.fn().mockResolvedValue(
      new Response(bytes, { headers: { "content-type": "video/mp4" } }),
    );
    const deps = makeDeps({ fetch: fetcher });
    const resp = await handleOmniStatus(post("status", { fileUri: FILE_URI }), deps);
    expect(resp.status).toBe(200);
    const json = await jsonOf(resp);
    expect(json).toMatchObject({ ok: true, mimeType: "video/mp4" });
    expect(json.base64).toBe(bytesToBase64(bytes));
    expect(fetcher.mock.calls[0][0]).toBe(FILE_URI);
    expect((fetcher.mock.calls[0][1] as RequestInit).headers).toMatchObject({
      "x-goog-api-key": GEMINI_KEY,
    });
  });

  it("never sends Frost_Gemini to a fileUri outside Google's Files API", async () => {
    const deps = makeDeps();
    const bad = [
      "https://evil.example/v1beta/files/abc",
      "http://generativelanguage.googleapis.com/v1beta/files/abc",
      "https://generativelanguage.googleapis.com/v1beta/interactions/abc",
      "https://generativelanguage.googleapis.com.evil.com/v1beta/files/abc",
      "https://user:pass@generativelanguage.googleapis.com/v1beta/files/abc",
      "https://generativelanguage.googleapis.com/v1beta/files/../models/x",
      "file:///etc/passwd",
    ];
    for (const fileUri of bad) {
      expect(isAllowedOmniFileUri(fileUri), fileUri).toBe(false);
      const resp = await handleOmniStatus(post("status", { fileUri }), deps);
      expect(resp.status, fileUri).toBe(400);
    }
    expect(isAllowedOmniFileUri(FILE_URI)).toBe(true);
    expect(deps.fetch).not.toHaveBeenCalled();
  });
});
