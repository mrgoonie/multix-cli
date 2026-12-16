import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MODEL_CAPABILITIES } from "../../../../src/capabilities/model-registry.js";
import { MultixError, ProviderError, ValidationError } from "../../../../src/core/errors.js";
import { WaveSpeedClient } from "../../../../src/providers/wavespeed/client.js";

const MODEL = "bytedance/seed3d-2.0/image-to-3d";

function json(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}
const client = (fetcher: unknown) =>
  new WaveSpeedClient("private-key", "https://api.wavespeed.ai/api/v3", fetcher as typeof fetch);

async function submitError(response: () => Response): Promise<unknown> {
  const fetcher = vi.fn(async () => response());
  const err = await client(fetcher)
    .submit(MODEL, { image: "https://example.com/a.png" })
    .catch((error: unknown) => error);
  expect(fetcher).toHaveBeenCalledTimes(1);
  return err;
}

describe("WaveSpeedAI submit after a 2xx answer", () => {
  it.each([
    ["an empty body", () => new Response("", { status: 200 })],
    ["an envelope without data", () => json({ code: 200, message: "success" })],
    ["a non-200 envelope code", () => json({ code: 500, message: "busy" })],
    ["a body that is not JSON", () => new Response("<html>", { status: 200 })],
    ["a body over 2 MB", () => new Response("x".repeat(2 * 1024 * 1024 + 1), { status: 200 })],
  ])("maps %s to UNKNOWN_REMOTE_STATE", async (_label, response) => {
    const err = await submitError(response);
    expect(err).toBeInstanceOf(MultixError);
    expect((err as MultixError).code).toBe("UNKNOWN_REMOTE_STATE");
  });

  it("keeps a 4xx refusal a definite error", async () => {
    const err = await submitError(() => new Response("bad", { status: 400 }));
    expect((err as MultixError).code).not.toBe("UNKNOWN_REMOTE_STATE");
  });
});

describe("WaveSpeedAI upload ticket download_url", () => {
  it("refuses a private-host download_url before sending any bytes", async () => {
    const fetcher = vi.fn(async () => new Response(null, { status: 204 }));
    await expect(
      client(fetcher).uploadBytes(
        {
          download_url: "https://169.254.169.254/latest/meta-data",
          upload: { url: "https://storage.example.com/signed?token=t", method: "PUT" },
        },
        new Uint8Array([1]),
      ),
    ).rejects.toBeInstanceOf(ProviderError);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe("WaveSpeedAI 3D registry formats", () => {
  it("claims GLB for every model and FBX only for Tripo (quad)", () => {
    const rows = MODEL_CAPABILITIES.filter((m) => m.provider === "wavespeed");
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      const formats = row.outputs[0]?.formats;
      expect(formats).toEqual(row.model.startsWith("tripo3d/") ? ["glb", "fbx"] : ["glb"]);
    }
  });
});

describe("wavespeed commands", () => {
  const dirs: string[] = [];
  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    for (const dir of dirs.splice(0)) await fs.rm(dir, { recursive: true, force: true });
  });

  async function run(args: string[]) {
    const { Command } = await import("commander");
    const { registerWaveSpeedCommands } = await import(
      "../../../../src/providers/wavespeed/commands/index.js"
    );
    const program = new Command().exitOverride();
    registerWaveSpeedCommands(program);
    return program.parseAsync(["node", "multix", "wavespeed", ...args]);
  }

  it("validates the run model ID before the key lookup and any --file upload", async () => {
    vi.stubEnv("WAVESPEED_API_KEY", "test-key");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    await expect(run(["run", "a/../b", "--file", "image=./missing.png"])).rejects.toBeInstanceOf(
      ValidationError,
    );
    vi.stubEnv("WAVESPEED_API_KEY", "");
    await expect(run(["run", "a/../b", "--input", "{}"])).rejects.toBeInstanceOf(ValidationError);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("names files from the validated ID, never the result body's id", async () => {
    vi.stubEnv("WAVESPEED_API_KEY", "test-key");
    vi.stubEnv("WAVESPEED_BASE_URL", "");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "multix-wave-"));
    dirs.push(dir);
    const out = path.join(dir, "out");
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/predictions/pred_ok/result")) {
        return json({
          code: 200,
          data: {
            id: "../../x",
            status: "completed",
            outputs: ["https://cdn.example.com/model.glb"],
            cost: 999,
          },
        });
      }
      return new Response(new Uint8Array([1, 2, 3]), { status: 200 });
    });
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => logs.push(String(line)));
    await run(["status", "pred_ok", "--wait", "--output-dir", out]);
    const printed = JSON.parse(logs.at(-1) ?? "{}");
    expect(printed.id).toBe("pred_ok");
    expect(printed.files).toEqual([path.join(out, "wavespeed-pred_ok-1.glb")]);
    expect(printed).not.toHaveProperty("provider_reported_price");
    expect(JSON.stringify(printed)).not.toContain("999");
    expect(await fs.readdir(out)).toEqual(["wavespeed-pred_ok-1.glb"]);
    await expect(fs.stat(path.join(dir, "x"))).rejects.toThrow();
  });

  async function statusWith(
    outputs: string[],
    types: Record<string, string>,
    extra: (dir: string) => string[],
  ) {
    vi.stubEnv("WAVESPEED_API_KEY", "test-key");
    vi.stubEnv("WAVESPEED_BASE_URL", "");
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "multix-wave-"));
    dirs.push(dir);
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.includes("/predictions/pred_ok/result")) {
        return json({ code: 200, data: { status: "completed", model: MODEL, outputs } });
      }
      const type = types[url];
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: type ? { "content-type": type } : {},
      });
    });
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line: unknown) => logs.push(String(line)));
    const out = path.join(dir, "out");
    await run(["status", "pred_ok", "--wait", "--output-dir", out, ...extra(dir)]);
    return { dir, out, printed: JSON.parse(logs.at(-1) ?? "{}") };
  }

  it("saves the mesh to --output and the other files to the output dir", async () => {
    const { dir, out, printed } = await statusWith(
      ["https://cdn.example.com/preview.png", "https://cdn.example.com/model.glb"],
      {},
      (d) => ["--output", path.join(d, "chest.glb")],
    );
    expect(printed.files).toEqual([
      path.join(out, "wavespeed-pred_ok-1.png"),
      path.join(dir, "chest.glb"),
    ]);
    expect((await fs.readdir(out)).sort()).toEqual(["wavespeed-pred_ok-1.png"]);
  });

  it("names extensionless outputs by Content-Type, else .bin, never .glb blindly", async () => {
    const { out, printed } = await statusWith(
      ["https://cdn.example.com/mesh", "https://cdn.example.com/blob"],
      {
        "https://cdn.example.com/mesh": "model/gltf-binary",
        "https://cdn.example.com/blob": "application/octet-stream",
      },
      () => [],
    );
    expect(printed.files).toEqual([
      path.join(out, "wavespeed-pred_ok-1.glb"),
      path.join(out, "wavespeed-pred_ok-2.bin"),
    ]);
  });
});
