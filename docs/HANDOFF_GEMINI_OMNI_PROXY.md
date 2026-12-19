# Handoff — Gemini Omni 1.2 Flash Control Center proxy

CODED on this branch. **Not merged. Not deployed. Not live.** Edge functions become live only after Lovable **Edge Functions → redeploy**. Publish does not redeploy them.

AVT's companion change is expected to call these exact paths and JSON shapes. This repo does not put a Gemini key in AVT.

## Status going in

| Thing | State |
|---|---|
| Code on this branch | Omni generate + status proxies, config, unit tests |
| Code on `main` | not merged |
| Schema in the live database | none needed |
| Edge functions live | not redeployed |
| Frontend published | not needed |
| Validated locally | unit tests with mocked Google; no live Omni call |

## Hard rules

* No `supabase` CLI. A 403 there is a false wall.
* No supabase.com dashboard.
* SQL is not required for this change.
* Functions → **Lovable → Edge Functions → redeploy**. Name the functions.
* Do not copy `Frost_Gemini` into AVT secrets.
* Do not change `video-providers-veo-generate` or `image-providers-gemini-generate`.

## Coordinates

| | |
|---|---|
| Lovable project id | `7fce9fc6-fd96-4a31-8a89-649f00298c51` |
| Supabase (Lovable Cloud) | `wkzwcfmvnwolgrdpnygc` |
| Repo | `github.com/fendifrost-dot/fendi-control-center` |
| Functions to redeploy | `video-providers-omni-generate`, `video-providers-omni-status` |
| Secrets already expected | `Frost_Gemini`, `AVT_PROXY_KEY` (presence yes/no only; never paste values) |

## After merge — redeploy

1. Lovable project `7fce9fc6-fd96-4a31-8a89-649f00298c51` → Edge Functions → redeploy **`video-providers-omni-generate`** and **`video-providers-omni-status`** from the merged revision. Do not Publish for this change.

### Verify deploy (never optional)

Unauthenticated POST `{}` to each function:

```bash
curl -s -o /tmp/omni-generate.json -w '%{http_code}\n' \
  -X POST 'https://wkzwcfmvnwolgrdpnygc.supabase.co/functions/v1/video-providers-omni-generate' \
  -H 'content-type: application/json' -d '{}'
curl -s -o /tmp/omni-status.json -w '%{http_code}\n' \
  -X POST 'https://wkzwcfmvnwolgrdpnygc.supabase.co/functions/v1/video-providers-omni-status' \
  -H 'content-type: application/json' -d '{}'
```

* `401` and body containing `UNAUTHORISED` → deployed and refusing a missing `x-api-key`.
* `404` → not deployed.
* `503` boot failure is not success.

Control: the same POST to a made-up function name must be `404`.

## Dry-run probe (no Google call)

Authenticated with `AVT_PROXY_KEY` in `x-api-key` (from the environment, never chat):

```bash
curl -s -X POST 'https://wkzwcfmvnwolgrdpnygc.supabase.co/functions/v1/video-providers-omni-generate' \
  -H 'content-type: application/json' \
  -H "x-api-key: $AVT_PROXY_KEY" \
  -d '{"dryRun":true}'
```

**Expected exactly when `Frost_Gemini` is set:** HTTP 200 and
`{"ok":true,"dryRun":true,"billed":false,"keyConfigured":true,"keyMissing":[]}`.

If the key is missing: HTTP 200, `keyConfigured:false`, `keyMissing:["Frost_Gemini"]`. That is a configuration finding, not a reason to add a Gemini key to AVT.

A live generate (`body.model` must be exactly `gemini-omni-1.2-flash`) is a paid Google call. This handoff does not authorise one.

## Report back

1. Merge SHA.
2. Which functions were redeployed.
3. Unauthenticated HTTP statuses and bodies.
4. Dry-run HTTP status and JSON.
5. Whether a paid call was made (default: no).

## Do not

* Do not mark anything verified from this file. Verification is the live output above.
* Do not retry a generate that may already have been billed.
* Do not send `Frost_Gemini` to any host other than `generativelanguage.googleapis.com`.
* Do not rewrite `gemini-omni-1.1-flash` or any other id to `gemini-omni-1.2-flash`.
