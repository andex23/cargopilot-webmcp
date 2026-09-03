import assert from "node:assert/strict";
import { parseBridgeResponse } from "../chrome-extension/bridge-response.js";

const json = await parseBridgeResponse(new Response(JSON.stringify({ ok: true, data: { ready: true } }), {
  status: 200,
  headers: { "Content-Type": "application/json" },
}), "Test JSON");
assert.equal(json.data.ready, true);

await assert.rejects(
  () => parseBridgeResponse(new Response(null, { status: 204 }), "Test empty"),
  (error) => error.code === "EMPTY_RESPONSE" && /empty 204 response/i.test(error.message),
);

await assert.rejects(
  () => parseBridgeResponse(new Response("not-json", { status: 502, headers: { "Content-Type": "text/plain" } }), "Test invalid"),
  (error) => error.code === "INVALID_JSON" && /non-JSON 502 response/i.test(error.message),
);

await assert.rejects(
  () => parseBridgeResponse(new Response(JSON.stringify({ ok: false, summary: "Rejected safely", code: "INVALID_INPUT" }), { status: 400, headers: { "Content-Type": "application/json" } }), "Test API error"),
  (error) => error.code === "INVALID_INPUT" && error.message === "Rejected safely",
);

console.log(JSON.stringify({ valid: true, cases: ["json", "empty-204", "invalid-json", "json-error"] }));
