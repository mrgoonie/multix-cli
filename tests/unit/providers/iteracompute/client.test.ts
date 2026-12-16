import { describe, expect, it } from "vitest";
import {
  IteraComputeClient,
  isIteraComputeImageModel,
  listIteraComputeModels,
} from "../../../../src/providers/iteracompute/client.js";

type Call = { url: string; init?: RequestInit };

function fakeFetch(responses: Array<{ status?: number; body: unknown }>) {
  const calls: Call[] = [];
  const fetch = async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init });
    const next = responses.shift() ?? { status: 200, body: {} };
    return new Response(JSON.stringify(next.body), {
      status: next.status ?? 200,
      headers: { "Content-Type": "application/json" },
    });
  };
  return { fetch: fetch as typeof globalThis.fetch, calls };
}

const header = (c: Call | undefined, name: string) => new Headers(c?.init?.headers).get(name);

describe("IteraComputeClient", () => {
  it("requires ITERACOMPUTE_API_KEY", () => {
    expect(() => new IteraComputeClient({ apiKey: "  " })).toThrow(/ITERACOMPUTE_API_KEY/);
  });

  it("posts JSON to /images/generations with Bearer auth", async () => {
    const { fetch, calls } = fakeFetch([
      {
        body: {
          created: 1700000000,
          data: [{ b64_json: "iVBORw0KGgo=" }],
        },
      },
    ]);
    const client = new IteraComputeClient({
      apiKey: "ic-test-key",
      baseUrl: "https://ic.example/v1/",
      fetch,
    });
    const res = await client.generateImage({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a red fox",
      size: "1024x1024",
    });
    expect(res.data).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://ic.example/v1/images/generations");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(header(calls[0], "authorization")).toBe("Bearer ic-test-key");
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a red fox",
      size: "1024x1024",
    });
  });

  it("throws ProviderError when generateImage returns empty data", async () => {
    const { fetch } = fakeFetch([{ body: { data: [] } }]);
    const client = new IteraComputeClient({ apiKey: "ic-k", fetch });
    await expect(
      client.generateImage({ model: "openai/gpt-image-2.6-sunburst", prompt: "x" }),
    ).rejects.toThrow(/returned no images/);
  });

  it("posts multipart/form-data to /images/edits with image and mask", async () => {
    const { fetch, calls } = fakeFetch([
      {
        body: {
          data: [{ url: "https://cdn.example/out.png" }],
        },
      },
    ]);
    const client = new IteraComputeClient({
      apiKey: "ic-edit-key",
      baseUrl: "https://ic.example/v1",
      fetch,
    });
    const res = await client.editImage({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "watercolor",
      images: [
        {
          blob: new Blob([new Uint8Array([1, 2])], { type: "image/png" }),
          filename: "in.png",
        },
      ],
      mask: {
        blob: new Blob([new Uint8Array([3, 4])], { type: "image/png" }),
        filename: "m.png",
      },
      size: "1024x1024",
    });
    expect(res.data[0]?.url).toBe("https://cdn.example/out.png");
    expect(calls[0]?.url).toBe("https://ic.example/v1/images/edits");
    expect(calls[0]?.init?.method).toBe("POST");
    expect(header(calls[0], "authorization")).toBe("Bearer ic-edit-key");
    expect(calls[0]?.init?.body).toBeInstanceOf(FormData);
    const sent = calls[0]?.init?.body as FormData;
    expect(sent.get("model")).toBe("openai/gpt-image-2.6-sunburst");
    expect(sent.get("prompt")).toBe("watercolor");
    expect(sent.getAll("image")).toHaveLength(1);
    expect(sent.get("mask")).toBeInstanceOf(File);
  });

  it("surfaces HTTP errors from /images/edits", async () => {
    const { fetch } = fakeFetch([{ status: 400, body: { error: { message: "bad mask" } } }]);
    const client = new IteraComputeClient({ apiKey: "ic-k", fetch });
    await expect(
      client.editImage({
        model: "openai/gpt-image-2.6-sunburst",
        prompt: "p",
        images: [
          {
            blob: new Blob([new Uint8Array([1])], { type: "image/png" }),
            filename: "a.png",
          },
        ],
      }),
    ).rejects.toThrow(/400|bad mask/i);
  });

  it("posts to /images/price-estimate with auth and returns live total USD quote", async () => {
    const { fetch, calls } = fakeFetch([
      {
        body: {
          model: "openai/gpt-image-2.6-sunburst",
          currency: "USD",
          n: 2,
          reservation_cost_micros: 3948600,
          reservation_cost_usd: "3.9486",
        },
      },
    ]);
    const client = new IteraComputeClient({
      apiKey: "ic-price-key",
      baseUrl: "https://ic.example/v1",
      fetch,
    });
    const quote = await client.estimateImagePrice({
      model: "openai/gpt-image-2.6-sunburst",
      prompt: "a blue cup",
      size: "1024x1024",
      quality: "low",
      n: 2,
    });
    expect(quote).toEqual({
      model: "openai/gpt-image-2.6-sunburst",
      currency: "USD",
      n: 2,
      reservation_cost_micros: 3948600,
      reservation_cost_usd: "3.9486",
    });
    expect(calls[0]?.url).toBe("https://ic.example/v1/images/price-estimate");
    expect(header(calls[0], "authorization")).toBe("Bearer ic-price-key");
  });
});

describe("listIteraComputeModels", () => {
  const catalogPayload = {
    data: [
      {
        id: "openai/gpt-image-2.6-sunburst",
        model_disclosure: {
          request_contract: {
            gateway_endpoints: ["/v1/images/generations", "/v1/images/edits"],
          },
        },
      },
      {
        id: "deepseek/deepseek-v3",
        model_disclosure: {
          request_contract: {
            gateway_endpoints: ["/v1/chat/completions"],
          },
        },
      },
    ],
  };

  it("calls GET /v1/models without auth and filters image models by default", async () => {
    const { fetch, calls } = fakeFetch([{ body: catalogPayload }, { body: catalogPayload }]);
    const imageModels = await listIteraComputeModels({ baseUrl: "https://ic.example/v1", fetch });
    expect(imageModels.map((m) => m.id)).toEqual(["openai/gpt-image-2.6-sunburst"]);
    expect(calls[0]?.url).toBe("https://ic.example/v1/models");
    expect(header(calls[0], "authorization")).toBeNull();

    const allModels = await listIteraComputeModels({
      baseUrl: "https://ic.example/v1",
      fetch,
      imageOnly: false,
    });
    expect(allModels.map((m) => m.id)).toEqual([
      "openai/gpt-image-2.6-sunburst",
      "deepseek/deepseek-v3",
    ]);
    const [first, second] = allModels;
    expect(first && isIteraComputeImageModel(first)).toBe(true);
    expect(second && isIteraComputeImageModel(second)).toBe(false);
  });
});
