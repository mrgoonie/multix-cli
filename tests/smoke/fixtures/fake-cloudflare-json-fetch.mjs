// Preloaded with `node --import` by the agent-mode smoke tests: answers Cloudflare
// Workers AI with HTTP 200 JSON (an id, a model and usage) where the speech command
// expects MPEG audio, so the command throws without reading the body. The headers
// arrive at once and the body FAKE_CF_BODY_DELAY_MS later ("never": it never ends),
// so the run is finalized while the body is still in flight.
// Every other request goes to the real fetch.

const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = String(input instanceof Request ? input.url : input);
  if (!url.startsWith("https://api.cloudflare.com/")) return realFetch(input, init);
  const delay = process.env.FAKE_CF_BODY_DELAY_MS ?? "0";
  const json = JSON.stringify({
    id: "cf-req-1",
    model: "@cf/myshell-ai/melotts-served",
    usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
  });
  const body = new ReadableStream({
    start(controller) {
      if (delay === "never") {
        // A stalled socket keeps the process alive; a bare pending promise would not.
        setInterval(() => {}, 1_000);
        return;
      }
      setTimeout(() => {
        controller.enqueue(new TextEncoder().encode(json));
        controller.close();
      }, Number(delay));
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
};
