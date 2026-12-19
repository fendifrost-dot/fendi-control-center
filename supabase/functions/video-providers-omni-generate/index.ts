/**
 * Gemini Omni 1.2 Flash generate proxy.
 *
 * AVT posts `{ body, avt_user_id?, avt_project_id?, avt_shot_id?, jobRowId? }`
 * (or `{ dryRun: true }`). Control Center authenticates with AVT_PROXY_KEY,
 * reads `Frost_Gemini`, and POSTs `body` to Google's Interactions API.
 * The Gemini key never leaves Control Center.
 *
 * Docs: https://aistudio.google.com/docs/omni
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  checkProxyAuth,
  startLog,
  finishLog,
} from "../_shared/video-providers/proxy.ts";
import { handleOmniGenerate, readFrostGemini } from "../_shared/video-providers/omni.ts";

serve((req) =>
  handleOmniGenerate(req, {
    corsHeaders,
    checkProxyAuth,
    getApiKey: () => readFrostGemini((name) => Deno.env.get(name)),
    fetch,
    startLog,
    finishLog,
  })
);
