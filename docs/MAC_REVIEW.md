# Mac review · staging handoff

Source baseline `adcb7bcce43a835e2e2262ddaf10a96233b7d93c`. This branch has no deployment or live acceptance evidence. Keep production disabled. Runtime inventory and synthetic phone screenshots stay outside this public repository.

## Review boundaries

- `supabase/functions/control-center-mcp/index.ts` retains the existing POST JSON-RPC handler, DCR, owner consent, exact redirect matching, S256, resource checks and token validation in `_shared/ccMcpOauth.ts`. Existing Muse scope alone discovers no desktop tools. Owner approval in `src/pages/MacReview.tsx` binds a separate grant to a client ID from `src/pages/oauth/McpAuthorizePage.tsx`. The grant persists across reconnects for that ID. Disable it before retiring a connector. Inspector, mixed-provider and unverified Grokbot registrations cannot get grants. Avoid binding unfamiliar IDs. DCR display names are untrusted.
- `supabase/functions/_shared/macReview.ts` validates exact keys. Read grants expose mac_status and mac_job_status for the caller. App grants add mac_request_action and mac_cancel_job. Target studio and send a fresh UUID in request for each intent. Retries reuse it. Every ping, luna_status or luna_activate needs one owner decision. No agent supplies executable content or paths.
- `supabase/functions/mac-review/index.ts` verifies owner sessions or hashes a per-device Keychain credential. Gateway JWT verification is off to allow device authentication. The service-only RPC in `supabase/migrations/20261219010000_mac_review.sql` serializes transitions on one row. Polling claims once. Begin rechecks the issuer token, grant and short lease. Revocation or OAuth refresh can invalidate a pending job. A timeout after dispatch means the outcome is unknown. Check the Mac before a new request. Cancellation cannot reverse an OS launch already submitted.
- Jobs expire after two minutes. The lease lasts at most 25 seconds. Reports retry within the same process and lease. A crash never triggers action replay. Job and audit cleanup runs on dashboard access or polling after seven and thirty days respectively. For a hard retention deadline schedule independent approved cleanup before rollout. No screenshots, free-form results or forwarding to other integrations.
- Trust assumptions include an uncompromised owner login, Mac account, OAuth provider, TLS endpoint and service role. A compromised device can falsify receipts. A compromised service can mint approvals. Local LUNA permission is a separate opt-in. Legacy shell, Agent Hub, Telegram and any other local runners remain independent. The Mac pause button only controls this queue. The old shared bridge credential still confers legacy authority and cannot prove physical device identity. Keep it away from agents. Review legacy registration, command authorization and secret rotation separately before enabling those services.

## Local proof after staging approval

Use the signed-in standard user in the foreground with Command Line Tools installed. Replace PROJECTREF below with the verified staging project's 20-character reference. Check the endpoint before pairing. No login items, root, listeners, screen recording, Accessibility, Apple Events or security-setting changes are required.

```sh
swiftc -parse-as-library scripts/remote-bridge/MacReview.swift -o "$HOME/mac-review"
"$HOME/mac-review" pair PROJECTREF
"$HOME/mac-review" run PROJECTREF
```

Pair stores a random key in login Keychain and displays only its fingerprint. Enter that fingerprint privately in Remote Mac. Pairing starts paused and resets grants. Verify heartbeat and session availability, then resume. Connect one OAuth client, compare the exact ID, grant read-only and refresh tool discovery. Test denial before upgrading to approved actions and reviewing one ping. Stop with Control-C. Only after separate owner permission restart with `run-luna PROJECTREF`. This enables the fixed signed LUNA bundle and allows focus changes. Do not run multiple copies. An absent, invalid or differently signed app must remain blocked.

Local stop works without network access. Use Control-C or create `$HOME/.mac-review-paused` to block new work. Remove that marker deliberately to resume. For rotation stop the process, revoke the device in the owner UI, run `"$HOME/mac-review" forget PROJECTREF`, pair again and reapprove each client. Forget deletes only this project’s companion Keychain entry. Remove the binary after stopping and forgetting to uninstall.

## Release gates and rollback

1. Obtain explicit owner approval for the staging target and Mac access. Verify the Lovable environment, owner-only migration, OAuth tables, roles and secret presence privately. Use Lovable-managed deployment only. Check the new schema name and column for collisions. Wrap each migration in its own transaction. The legacy ALTER can wait on active queue writes.
2. Drain and stop legacy clients first. Apply both dated migrations in order in staging. Update `scripts/remote-bridge/run.mjs` together with `remote-bridge-api` and the authenticated health caller in `telegram-webhook`. Old pollers receive HTTP 426. Redeploy `mac-review` and `control-center-mcp` separately from publishing the frontend. Test legacy enqueue, handoff, receipt and Telegram health before restoring traffic.
3. Check actual anonymous, unrelated-user, expired-token, revoked-device and cross-client denials. Test each verified connector independently, including read-only denial and renewal. Exercise offline recovery, crash, sleep, lock, switch user, permission denial, missing app, pause and late result. The lock dictionary field is OS-dependent. Missing evidence blocks execution. If an unlocked Mac reports blocked, stop and validate a supported session signal before rollout. Never weaken the guard.
4. Obtain owner approval for one LUNA activation from a phone. Verify foreground state and receipt, then pause. Do not touch original sessions. Audio exports, duplicate-project testing, Frost Sampler, HEADROOM, Pro Tools, supervised input and Grokbot adapter work require separate validation and approval. No production release without security review and explicit sign-off.
5. Roll back by pausing, revoking and stopping locally. Disable the new endpoint, revoke service-role execution on public.mac_transition(text,text,text,jsonb), and restore the previous frontend and MCP versions. Keep the authenticated legacy health/receipt fixes where possible. If reverting legacy, drain first and revert runner, API and Telegram together. Leave additive data in place pending audited retention review. Avoid destructive schema drops.

## Reproduce checks

Run npm ci, npm run lint, npm run regression:build, npm test and npm run test:deno. Install the isolated test dependency with `npm install --no-save --ignore-scripts --prefix scripts/mac-review-tests @electric-sql/pglite@0.6.3`, then use `npm run test:mac` for the PostgreSQL lifecycle and Deno contract checks. Existing CI does not invoke this new script. Also run the bridge and Swift fixtures.

```sh
node --test scripts/remote-bridge/*.test.mjs
swiftc -D FIXTURE -parse-as-library scripts/remote-bridge/MacReview.swift -o "$TMPDIR/mac-review-fixture"
"$TMPDIR/mac-review-fixture"
```

Local receipts at review time included 119 Vitest, 228 Deno suite, 15 Agent Hub, one Mac schema contract, 14 Node bridge tests, the PGlite lifecycle test, Swift compilation and session/claim fixtures. Lint had 43 warnings and no errors. Vite reported a large chunk and stale browser data. These tests use synthetic identities and isolated tables.

## Next agent

Review the two migrations, provider bindings and session guard. Obtain staging and local authorization before following the release gates above. Record deployment versions, live negative tests and actual connector results privately. Leave unverified connectors disabled. Report residual risks and request separate production approval.

References include [MCP authorization](https://modelcontextprotocol.io/specification/latest/basic/authorization), [NSWorkspace](https://developer.apple.com/documentation/appkit/nsworkspace), [Apple Automation](https://support.apple.com/guide/mac-help/allow-apps-to-automate-and-control-other-apps-mchl108e1718/mac), [Apple Accessibility](https://support.apple.com/guide/mac-help/allow-accessibility-apps-to-access-your-mac-mh43185/mac), [OpenAI computer use](https://developers.openai.com/api/docs/guides/tools-computer-use) and [Skydive](https://openai.com/index/meet-skydive/). No Skydive integration is required.
