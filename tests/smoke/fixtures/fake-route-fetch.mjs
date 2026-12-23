// Preloaded with `node --import` by the routing smoke tests: answers fal's
// queue API and WaveSpeedAI's prediction API on this machine. FAKE_FAL picks
// what fal does with a submit; every request is appended to FAKE_ROUTE_LOG.
import fs from "node:fs";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const asset = "https://cdn.multix.example/mug.glb";
const mode = process.env.FAKE_FAL;
const queue = "https://queue.fal.run/tripo3d/h3.1";

globalThis.fetch = async (input, init = {}) => {
  const url = String(input instanceof Request ? input.url : input);
  const method = init.method ?? "GET";
  fs.appendFileSync(process.env.FAKE_ROUTE_LOG, `${method} ${url}\n`);
  if (url.startsWith("https://cdn.multix.example/")) {
    return new Response(new Uint8Array([0x67, 0x6c, 0x54, 0x46]), {
      headers: { "content-type": "model/gltf-binary" },
    });
  }
  if (url.startsWith("https://queue.fal.run/")) {
    if (method === "POST") {
      if (mode === "refused") return json({ detail: "This field is not accepted" }, 422);
      // The attempt's process ends with status 0 and prints no result.
      if (mode === "silent") process.reallyExit(0);
      // The attempt's process ends with status 0 before fal answered.
      if (mode === "exit") process.exit(0);
      if (mode === "gone") process.reallyExit(0);
      if (mode === "timeout") throw new TypeError("fetch failed: socket hang up");
      return json({
        request_id: "req-1",
        status_url: `${queue}/requests/req-1/status`,
        response_url: `${queue}/requests/req-1`,
      });
    }
    if (url.includes("/status")) {
      return mode === "poll" ? json({ detail: "gone" }, 404) : json({ status: "COMPLETED" });
    }
    return mode === "failed"
      ? json({ detail: "runner failed" }, 422)
      : json({ model_mesh: { url: asset } });
  }
  if (url.startsWith("https://api.wavespeed.ai/")) {
    if (method === "POST") return json({ code: 200, data: { id: "wave-1", status: "created" } });
    return json({ code: 200, data: { id: "wave-1", status: "completed", outputs: [asset] } });
  }
  // Atlas Cloud refuses a submit; its model list falls through to the error below.
  if (url.startsWith("https://api.atlascloud.ai/api/v1/model/generate")) {
    return json({ code: 401, msg: "invalid key" }, 401);
  }
  throw new TypeError(`fetch failed: unexpected ${url}`);
};
