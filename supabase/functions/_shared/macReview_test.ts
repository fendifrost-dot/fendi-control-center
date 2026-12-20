import {
  assert,
  assertFalse,
} from "https://deno.land/std@0.224.0/assert/mod.ts";
import { valid } from "./macReview.ts";

Deno.test("Mac grants and device operations cannot be supplied by a connector", () => {
  const base = {
    device: "studio",
    request: crypto.randomUUID(),
    action: "ping",
  };
  assert(valid("mcp", "mac_request_action", base));
  for (
    const change of [
      { actor: "owner" },
      { action: "shell" },
      { device: "other" },
      { request: 1 },
      { app: "LUNA" },
      { text: "test" },
    ]
  ) {
    assertFalse(valid("mcp", "mac_request_action", { ...base, ...change }));
  }
  for (
    const op of [
      "grant",
      "begin",
      "approve",
      "complete",
      "__proto__",
      "toString",
      "discover",
    ]
  ) {
    assertFalse(valid("mcp", op, {}));
  }
  assertFalse(
    valid("device", "poll", {
      device: "studio",
      available: "true",
      version: "1.0",
    }),
  );
  assertFalse(
    valid("device", "complete", {
      device: "studio",
      id: crypto.randomUUID(),
      lease: crypto.randomUUID(),
      outcome: "arbitrary output",
    }),
  );
  assertFalse(valid("owner", "pause", { device: "studio", extra: true }));
});
