/**
 * Gemini Omni 1.2 Flash status / file proxy.
 *
 * Mode A: `{ interactionId }` → GET /v1beta/interactions/{id}
 * Mode B: `{ fileUri }` → GET a Files API URL on generativelanguage.googleapis.com
 *
 * Auth is the shared AVT_PROXY_KEY. `Frost_Gemini` is sent only to Google.
 */

import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import {
  corsHeaders,
  checkProxyAuth,
} from "../_shared/video-providers/proxy.ts";
import { handleOmniStatus, readFrostGemini } from "../_shared/video-providers/omni.ts";

serve((req) =>
  handleOmniStatus(req, {
    corsHeaders,
    checkProxyAuth,
    getApiKey: () => readFrostGemini((name) => Deno.env.get(name)),
    fetch,
  })
);
