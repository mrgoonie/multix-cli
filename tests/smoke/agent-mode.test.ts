/**
 * Agent mode smoke tests: the --json envelope, --dry-run (no request leaves the
 * machine), exit-code classes, and the run ledger, against dist/cli.js.
 */

import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isolatedEnv } from "./child-env.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(__dirname, "../../dist/cli.js");
const SPAWN_TIMEOUT = 15_000;
// --import takes a URL; a bare Windows path (D:\...) reads as a URL scheme.
const FAKE_CDN = pathToFileURL(path.resolve(__dirname, "fixtures/fake-atlas-cdn-fetch.mjs")).href;
const FAKE_MEDIA_CDN = pathToFileURL(
  path.resolve(__dirname, "fixtures/fake-media-cdn-fetch.mjs"),
).href;

const FAKE_CF_JSON = pathToFileURL(
  path.resolve(__dirname, "fixtures/fake-cloudflare-json-fetch.mjs"),
).href;

// Windows cannot deliver POSIX signals to a child process: kill() ends it outright.
const describeSignals = process.platform === "win32" ? describe.skip : describe;

describe("agent mode (smoke)", { timeout: SPAWN_TIMEOUT }, () => {
  let tmp: string;
  let env: NodeJS.ProcessEnv;
  const run = (args: string[], extra: NodeJS.ProcessEnv = {}) =>
    execa("node", [CLI, ...args], {
      reject: false,
      cwd: tmp,
      extendEnv: false,
      env: { ...env, ...extra },
      timeout: SPAWN_TIMEOUT - 1_000,
    });
  const envelope = (stdout: string) => {
    const lines = stdout.trim().split("\n");
    expect(lines).toHaveLength(1);
    return JSON.parse(lines[0] ?? "{}");
  };

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-smoke-agent-"));
    env = {
      ...isolatedEnv(tmp),
      MULTIX_HISTORY: "1",
      MULTIX_HISTORY_FILE: path.join(tmp, "h.jsonl"),
    };
  });
  afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

  it("prints one envelope with a usage class for a parse error", async () => {
    const result = await run(["gemini", "generate", "--json"]);
    expect(result.exitCode).toBe(2);
    const out = envelope(result.stdout);
    expect(out).toMatchObject({
      schema: "multix.result/v1",
      ok: false,
      command: "gemini generate",
      provider: "gemini",
    });
    expect(out.error.retryable).toBe(false);
    expect(out.next).toContain("multix gemini generate --help");
  });

  it("reports a missing key with exit 3 and the env name", async () => {
    const result = await run(["fal", "image", "a cat", "--json"], { FAL_KEY: "" });
    expect(result.exitCode).toBe(3);
    const out = envelope(result.stdout);
    expect(out.error).toMatchObject({ code: "MISSING_KEY", env: "FAL_KEY" });
    expect(out.next).toContain("multix check");
  });

  it("dry run shows the first request without sending it or the key", async () => {
    const result = await run(["fal", "image", "a cat", "--dry-run", "--json"], {
      FAL_KEY: "test-key-not-real",
      // Any real request would fail fast instead of hanging.
      HTTPS_PROXY: "http://127.0.0.1:9",
    });
    expect(result.exitCode).toBe(0);
    const out = envelope(result.stdout);
    expect(out).toMatchObject({ ok: true, dry_run: true, outputs: [] });
    expect(out.request.method).toBe("POST");
    expect(out.request.url).toMatch(/^https:\/\/[^?]+$/);
    expect(result.stdout).not.toContain("test-key-not-real");
    expect(out.next[0]).toBe("multix fal image 'a cat' --json");
  });

  it("checks OpenRouter video guidance even when --estimate exits before the action", async () => {
    const result = await run(["openrouter", "i2v", "--prompt", "waves", "--estimate", "--json"]);
    expect(result.exitCode).toBe(2);
    expect(envelope(result.stdout).error.message).toMatch(
      /--image-url or at least one --ref-image/,
    );
  });

  it("dry-runs OpenRouter video references without revealing image bytes or signed URLs", async () => {
    const image = Buffer.from("89504e470d0a1a0a", "hex");
    fs.writeFileSync(path.join(tmp, "frame.png"), image);
    const result = await run(
      [
        "openrouter",
        "i2v",
        "--prompt",
        "waves",
        "--ref-image",
        "frame.png",
        "--ref-image",
        "https://cdn.example.com/b.png?sig=PRIVATE",
        "--no-generate-audio",
        "--dry-run",
        "--json",
      ],
      { OPENROUTER_API_KEY: "sk-or-not-real", HTTPS_PROXY: "http://127.0.0.1:9" },
    );
    expect(result.exitCode).toBe(0);
    const out = envelope(result.stdout);
    expect(out).toMatchObject({
      dry_run: true,
      outputs: [],
      request: {
        method: "POST",
        url: "https://openrouter.ai/api/v1/videos",
        body: {
          generate_audio: false,
          input_references: [
            { image_url: { url: expect.stringMatching(/^<\d+ chars>$/) } },
            { image_url: { url: "https://cdn.example.com/b.png?[redacted]" } },
          ],
        },
      },
    });
    expect(out.request.body).not.toHaveProperty("frame_images");
    const text = result.stdout + result.stderr + fs.readFileSync(path.join(tmp, "h.jsonl"), "utf8");
    expect(text).not.toContain(image.toString("base64"));
    expect(text).not.toMatch(/PRIVATE|sk-or-not-real/);
  });

  it("dry run of openrouter transcribe shows the multipart upload or the URL body", async () => {
    fs.writeFileSync(path.join(tmp, "talk.mp3"), new Uint8Array(2000));
    const keyEnv = { OPENROUTER_API_KEY: "sk-or-not-real", HTTPS_PROXY: "http://127.0.0.1:9" };
    const file = await run(
      ["openrouter", "transcribe", "--input", "talk.mp3", "--dry-run", "--json"],
      keyEnv,
    );
    expect(file.exitCode).toBe(0);
    const upload = envelope(file.stdout);
    expect(upload).toMatchObject({ ok: true, dry_run: true, outputs: [] });
    expect(upload.request).toMatchObject({
      method: "POST",
      url: "https://openrouter.ai/api/v1/audio/transcriptions",
      body: { file: "<file 2000 bytes>", model: "openai/whisper-large-v3-turbo" },
    });
    const url = await run(
      [
        "openrouter",
        "transcribe",
        "--input",
        "https://cdn.example.com/talk.m4a",
        "--dry-run",
        "--json",
      ],
      keyEnv,
    );
    expect(url.exitCode).toBe(0);
    expect(envelope(url.stdout).request.body.input_audio).toEqual({
      url: "https://cdn.example.com/talk.m4a",
      format: "m4a",
    });
    expect(file.stdout + url.stdout).not.toContain("sk-or-not-real");
  });

  it("dry run never prints a URL query value from the request body", async () => {
    const image = "https://cdn.example.com/x/a.png?sig=SECRETSIG";
    const result = await run(
      ["fal", "video", "a cat", "--image-url", image, "--dry-run", "--json"],
      {
        FAL_KEY: "test-key-not-real",
        HTTPS_PROXY: "http://127.0.0.1:9",
      },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).not.toContain("SECRETSIG");
    expect(envelope(result.stdout).request.body.image_url).toBe(
      "https://cdn.example.com/x/a.png?[redacted]",
    );
  });

  it("dry run next[] and the ledger hide a token query under any credential name", async () => {
    const result = await run(
      [
        "fal",
        "video",
        "a cat",
        "--image-url=https://x.example.com/a.png?auth=SECRET",
        "--dry-run",
        "--json",
      ],
      { FAL_KEY: "test-key-not-real", HTTPS_PROXY: "http://127.0.0.1:9" },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout + result.stderr).not.toContain("SECRET");
    expect(envelope(result.stdout).next[0]).toBe(
      "multix fal video 'a cat' '--image-url=https://x.example.com/a.png?[redacted]' --json",
    );
    expect(fs.readFileSync(path.join(tmp, "h.jsonl"), "utf8")).not.toContain("SECRET");
  });

  it.skipIf(process.platform === "win32")(
    "Codex EXEC dry run redacts URL queries in the program args",
    async () => {
      // A fake `codex` that only answers `codex login status`; the dry run stops before exec.
      const bin = path.join(tmp, "bin");
      fs.mkdirSync(bin);
      fs.writeFileSync(
        path.join(bin, "codex"),
        `#!/bin/sh
echo "$*" >> "$TMPDIR/codex-calls"
echo 'Logged in using ChatGPT'
`,
        { mode: 0o755 },
      );
      const result = await run(
        [
          "openai",
          "generate",
          "--prompt",
          "https://y.example/w?v=PLAINQ https://x.example.com/a.png?auth=SECRET",
          "--driver",
          "codex",
          // The prompt includes this path twice. Keep it below the dry-run preview limit.
          "--output",
          "/tmp/multix-codex-dry-run-image.png",
          "--dry-run",
          "--json",
        ],
        { PATH: `${bin}:${env.PATH ?? ""}` },
      );
      expect(result.exitCode, result.stdout + result.stderr).toBe(0);
      const out = envelope(result.stdout);
      expect(fs.readFileSync(path.join(tmp, "codex-calls"), "utf8")).toBe("login status\n");
      expect(out.request).toMatchObject({ method: "EXEC", url: "codex" });
      const args = JSON.stringify(out.request.body);
      expect(args).not.toContain("SECRET");
      expect(args).not.toContain("PLAINQ");
      expect(args).toContain("https://y.example/w?[redacted]");
      expect(args).toContain("https://x.example.com/a.png?[redacted]");
    },
  );

  it("replicate run takes its <model> argument as the requested model", async () => {
    const paths: string[] = [];
    const server = http.createServer((req, res) => {
      paths.push(`${req.method} ${req.url}`);
      res.writeHead(201, { "content-type": "application/json" });
      res.end(JSON.stringify({ id: "pred-1", model: "acme/flux-pro", status: "starting" }));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await run(
        ["replicate", "run", "acme/flux", "--input", "{}", "--async", "--json"],
        {
          REPLICATE_API_TOKEN: "test-key-not-real",
          REPLICATE_BASE_URL: `http://127.0.0.1:${port}/v1`,
        },
      );
      expect(paths).toEqual(["POST /v1/models/acme/flux/predictions"]);
      const out = envelope(result.stdout);
      expect(out).toMatchObject({
        model_requested: "acme/flux",
        model_resolved: "acme/flux-pro",
        job: { provider: "replicate", id: "pred-1", attempt: 1 },
      });
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  describe("a command that throws after a JSON response it never read", () => {
    const cloudflare = (delay: string) =>
      execa(
        "node",
        [
          "--import",
          FAKE_CF_JSON,
          CLI,
          "cloudflare",
          "generate-speech",
          "--text",
          "hi",
          // Named, so the request path pairs the response's served model with it.
          "--model",
          "@cf/myshell-ai/melotts",
          "--json",
        ],
        {
          reject: false,
          cwd: tmp,
          extendEnv: false,
          env: {
            ...env,
            CLOUDFLARE_API_TOKEN: "test-key-not-real",
            CLOUDFLARE_ACCOUNT_ID: "acct-not-real",
            FAKE_CF_BODY_DELAY_MS: delay,
          },
          timeout: SPAWN_TIMEOUT - 1_000,
        },
      );

    it("still reports the job, usage and served model the body carried", async () => {
      // The body lands after the command has thrown, so only the settle wait records it.
      const result = await cloudflare("300");
      expect(result.exitCode).not.toBe(0);
      const out = envelope(result.stdout);
      expect(out.ok).toBe(false);
      expect(out.error.message).toContain("did not return MPEG audio");
      expect(out).toMatchObject({
        model_requested: "@cf/myshell-ai/melotts",
        model_resolved: "@cf/myshell-ai/melotts-served",
        job: { provider: "cloudflare", id: "cf-req-1" },
      });
      expect(out.usage.tokens).toEqual({ input: 12, output: 34, total: 46 });
    });

    it("bounds the wait when the body never ends", async () => {
      const started = Date.now();
      const result = await cloudflare("never");
      // The settle bound (1 s on this path) plus process start-up, with CI headroom.
      expect(Date.now() - started).toBeLessThan(6_000);
      expect(result.timedOut).toBe(false);
      const out = envelope(result.stdout);
      expect(out.ok).toBe(false);
      expect(out.error.message).toContain("did not return MPEG audio");
    });
  });

  it("redacts a signed URL a provider echoes in its error from the envelope and ledger", async () => {
    const server = http.createServer((_req, res) => {
      res.writeHead(400, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          detail: "Failed to download https://cdn.example.com/a.png?X-Amz-Signature=SECRETSIG",
        }),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as AddressInfo;
    try {
      const result = await run(["fal", "image", "a cat", "--json"], {
        FAL_KEY: "test-key-not-real",
        FAL_BASE_URL: `http://127.0.0.1:${port}`,
      });
      expect(result.exitCode).toBe(5);
      expect(result.stdout + result.stderr).not.toContain("SECRETSIG");
      const out = envelope(result.stdout);
      expect(out.error).toMatchObject({ code: "PROVIDER_REJECTED", http_status: 400 });
      expect(out.error.message).toContain("https://cdn.example.com/a.png?[redacted]");
      const ledger = fs.readFileSync(path.join(tmp, "h.jsonl"), "utf8");
      expect(ledger).toContain("[redacted]");
      expect(ledger).not.toContain("SECRETSIG");
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  });

  describeSignals("a signal while atlas waits on a submitted prediction", () => {
    /** Fake Atlas API: submit returns a processing prediction that never finishes. */
    async function withPendingAtlas(
      fn: (baseUrl: string, seen: { posts: number; polled: Promise<void> }) => Promise<void>,
    ) {
      let markPolled: () => void = () => {};
      const seen = {
        posts: 0,
        polled: new Promise<void>((r) => {
          markPolled = r;
        }),
      };
      const server = http.createServer((req, res) => {
        if (req.method === "POST") seen.posts++;
        else markPolled();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: 200,
            data: { id: "pred_sig01", status: "processing", outputs: null },
          }),
        );
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        await fn(`http://127.0.0.1:${port}/api/v1`, seen);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    const start = (baseUrl: string, extraArgs: string[]) =>
      execa(
        "node",
        [CLI, "atlas", "image", "a cat", "--no-validate", "--output", "my clips", ...extraArgs],
        {
          reject: false,
          cwd: tmp,
          extendEnv: false,
          env: { ...env, ATLASCLOUD_API_KEY: "test-key-not-real", ATLASCLOUD_BASE_URL: baseUrl },
          timeout: SPAWN_TIMEOUT - 1_000,
        },
      );
    const resume = 'multix atlas status pred_sig01 --wait --download --output "my clips"';

    it.each([
      ["SIGINT", 130],
      ["SIGTERM", 143],
    ] as const)("%s exits %i with the id and resume command, not a rerun", async (signal, code) => {
      await withPendingAtlas(async (baseUrl, seen) => {
        const child = start(baseUrl, ["--json"]);
        await seen.polled;
        child.kill(signal);
        const result = await child;
        expect(result.exitCode).toBe(code);
        const out = envelope(result.stdout);
        expect(out).toMatchObject({ ok: false, command: "atlas image", exit_code: code });
        expect(out.provider_ids).toContain("pred_sig01");
        expect(out.job).toEqual({ provider: "atlas", id: "pred_sig01", attempt: 1 });
        const entry = JSON.parse(fs.readFileSync(path.join(tmp, "h.jsonl"), "utf8").trim());
        expect(entry.job).toEqual(out.job);
        expect(entry.model_requested).toBe(out.model_requested);
        expect(entry.model_resolved).toBe(out.model_resolved);
        expect(out.next[0]).toBe(resume);
        expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
        expect(out.error.hint).toContain("Do not rerun; resume it");
        expect(out.error.hint).not.toMatch(/nothing was left behind/i);
        expect(seen.posts).toBe(1);
      });
    });

    it("prints the resume command in text mode", async () => {
      await withPendingAtlas(async (baseUrl, seen) => {
        const child = start(baseUrl, []);
        await seen.polled;
        child.kill("SIGINT");
        const result = await child;
        expect(result.exitCode).toBe(130);
        expect(result.stderr).toContain(`next: ${resume}`);
        expect(seen.posts).toBe(1);
      });
    });
  });

  describeSignals("a signal before or outside the wait on an atlas prediction", () => {
    /**
     * Fake Atlas API: the catalog, uploads and submits hang until the run is killed, polls
     * return a prediction that never finishes. `seen.hit` resolves on the first
     * request whose path ends with `stage`.
     */
    async function withHangingAtlas(
      stage: string,
      fn: (baseUrl: string, seen: { requests: string[]; hit: Promise<void> }) => Promise<void>,
    ) {
      let markHit: () => void = () => {};
      const seen = {
        requests: [] as string[],
        hit: new Promise<void>((r) => {
          markHit = r;
        }),
      };
      const server = http.createServer((req, res) => {
        const route = `${req.method} ${req.url}`;
        seen.requests.push(route);
        if (req.url?.endsWith(stage)) markHit();
        // Never answered: the signal comes first.
        if (req.method === "POST" || req.url?.endsWith("/models")) return;
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: 200,
            data: { id: "pred_sig02", status: "processing", outputs: null },
          }),
        );
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        await fn(`http://127.0.0.1:${port}/api/v1`, seen);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    const start = (baseUrl: string, args: string[]) =>
      execa("node", [CLI, "atlas", ...args, "--json"], {
        reject: false,
        cwd: tmp,
        extendEnv: false,
        env: { ...env, ATLASCLOUD_API_KEY: "test-key-not-real", ATLASCLOUD_BASE_URL: baseUrl },
        timeout: SPAWN_TIMEOUT - 1_000,
      });

    it("a signal during the submit says the prediction may exist, not a clean cancel", async () => {
      await withHangingAtlas("/model/generateImage", async (baseUrl, seen) => {
        const child = start(baseUrl, ["image", "a cat", "--no-validate"]);
        await seen.hit;
        child.kill("SIGINT");
        const result = await child;
        expect(result.exitCode).toBe(130);
        const out = envelope(result.stdout);
        expect(out).toMatchObject({ ok: false, command: "atlas image", exit_code: 130 });
        expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
        expect(out.error.hint).toContain("Atlas Cloud may have accepted");
        expect(out.error.hint).toContain("before resubmitting");
        expect(out.error.hint).not.toMatch(/nothing was left behind/i);
        expect(seen.requests.filter((r) => r.startsWith("POST"))).toHaveLength(1);
        // The unanswered submit counts as sent and cut off: the cost is not settled at $0.
        expect(out.cost).toMatchObject({ status: "uncertain" });
        expect(out.http).toMatchObject({ requests: 1, errors: 1 });
      });
    });

    /** `atlas status pred_sig02 --download --json` against a CDN that stalls; signal once it has. */
    async function stopDownload(signal: "SIGHUP" | "SIGTERM", cdnEnv: Record<string, string>) {
      const server = http.createServer((req, res) => {
        req.resume();
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            code: 200,
            data: {
              id: "pred_sig02",
              status: "completed",
              outputs: ["https://cdn.atlas.example/out.png"],
            },
          }),
        );
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      const marker = path.join(tmp, "cdn-started");
      try {
        const child = execa(
          "node",
          ["--import", FAKE_CDN, CLI, "atlas", "status", "pred_sig02", "--download", "--json"],
          {
            reject: false,
            cwd: tmp,
            extendEnv: false,
            env: {
              ...env,
              ...cdnEnv,
              ATLASCLOUD_API_KEY: "test-key-not-real",
              ATLASCLOUD_BASE_URL: `http://127.0.0.1:${port}/api/v1`,
              FAKE_CDN_MARKER: marker,
            },
            timeout: SPAWN_TIMEOUT - 1_000,
          },
        );
        const deadline = Date.now() + SPAWN_TIMEOUT - 3_000;
        while (!fs.existsSync(marker) && Date.now() < deadline) {
          await new Promise((r) => setTimeout(r, 25));
        }
        const partsBefore = fs.readdirSync(tmp).filter((n) => n.endsWith(".part"));
        child.kill(signal);
        return { result: await child, partsBefore };
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    it("SIGHUP mid-download removes the lock and temp file and exits 129 with the resume command", async () => {
      const { result, partsBefore } = await stopDownload("SIGHUP", {});
      // The lock and the temp file existed while the download ran.
      expect(partsBefore.length).toBeGreaterThan(0);
      expect(result.exitCode).toBe(129);
      const out = envelope(result.stdout);
      expect(out.next[0]).toBe("multix atlas status pred_sig02 --wait --download");
      expect(out.provider_ids).toContain("pred_sig02");
      expect(fs.readdirSync(tmp).filter((n) => n.endsWith(".part"))).toEqual([]);
    });

    it("a signal before the first output download answers exits 143 with the resume command", async () => {
      const { result, partsBefore } = await stopDownload("SIGTERM", { FAKE_CDN_NO_HEADERS: "1" });
      expect(partsBefore).toEqual([]);
      expect(result.exitCode).toBe(143);
      const out = envelope(result.stdout);
      expect(out).toMatchObject({ ok: false, command: "atlas status", exit_code: 143 });
      expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
      expect(out.next[0]).toBe("multix atlas status pred_sig02 --wait --download");
      expect(out.provider_ids).toContain("pred_sig02");
      expect(out.error.hint).toContain("resume it with the next command");
      expect(fs.readdirSync(tmp).filter((n) => n.endsWith(".part"))).toEqual([]);
    });

    it.each([
      ["image", "a cat"],
      ["run", "m/x", "--input", '{"prompt":"a cat"}'],
    ])("a signal while atlas %s loads the schema is a clean cancel", async (...args) => {
      await withHangingAtlas("/models", async (baseUrl, seen) => {
        const child = start(baseUrl, args);
        await seen.hit;
        child.kill("SIGINT");
        const result = await child;
        expect(result.exitCode).toBe(130);
        const out = envelope(result.stdout);
        expect(out).toMatchObject({ ok: false, command: `atlas ${args[0]}`, exit_code: 130 });
        expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
        expect(out.error.hint).toContain("no prediction was created or billed");
        expect(seen.requests.some((r) => r.startsWith("POST"))).toBe(false);
      });
    });

    it("a signal during a reference upload is a clean cancel with nothing submitted", async () => {
      fs.writeFileSync(path.join(tmp, "ref.png"), "PNGDATA");
      await withHangingAtlas("/model/uploadMedia", async (baseUrl, seen) => {
        const child = start(baseUrl, [
          "image-to-image",
          "--prompt",
          "make it blue",
          "--ref",
          "ref.png",
          "--no-validate",
        ]);
        await seen.hit;
        child.kill("SIGTERM");
        const result = await child;
        expect(result.exitCode).toBe(143);
        const out = envelope(result.stdout);
        expect(out).toMatchObject({ ok: false, command: "atlas image-to-image", exit_code: 143 });
        expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
        expect(out.error.hint).toContain("no prediction was created or billed");
        expect(seen.requests.some((r) => r.includes("/model/generate"))).toBe(false);
      });
    });

    it.each([
      ["SIGINT", 130],
      ["SIGHUP", 129],
    ] as const)(
      "status --wait stopped by %s exits %i with the resume command",
      async (signal, code) => {
        await withHangingAtlas("/model/prediction/pred_sig02", async (baseUrl, seen) => {
          const child = start(baseUrl, ["status", "pred_sig02", "--wait"]);
          await seen.hit;
          child.kill(signal);
          const result = await child;
          expect(result.exitCode).toBe(code);
          const out = envelope(result.stdout);
          expect(out).toMatchObject({ ok: false, command: "atlas status", exit_code: code });
          expect(out.provider_ids).toContain("pred_sig02");
          // A plain --wait never downloaded: its resume command does not either.
          expect(out.next[0]).toBe("multix atlas status pred_sig02 --wait");
          expect(out.error).toMatchObject({ code: "CANCELLED", retryable: false });
          expect(out.error.hint).toContain("resume it with the next command");
        });
      },
    );
  });

  describe("status --download --output <dir> lists the saved files in outputs", () => {
    const SUME_JOB = "job_0f0e0d0c-1111-4222-8333-444455556666";
    const cdn = (name: string) => `https://cdn.multix.example/${name}`;
    /** Loopback fake of the Atlas Cloud and Sume job reads, both completed with two outputs. */
    const routes: Record<string, unknown> = {
      "/api/v1/model/prediction/pred_dl01": {
        code: 200,
        data: { id: "pred_dl01", status: "completed", outputs: [cdn("a.png"), cdn("b.png")] },
      },
      [`/v1/jobs/${SUME_JOB}/status`]: {
        data: { job_id: SUME_JOB, status: "COMPLETED", sume_status: "completed", terminal: true },
      },
      [`/v1/jobs/${SUME_JOB}`]: { data: { job: { id: SUME_JOB, status: "completed" } } },
      [`/v1/jobs/${SUME_JOB}/result`]: {
        data: {
          job_id: SUME_JOB,
          status: "COMPLETED",
          result: {
            artifacts: ["a.png", "b.png"].map((name, i) => ({
              id: `artf_${i + 1}`,
              type: "image",
              url: cdn(name),
              content_type: "image/png",
            })),
          },
        },
      },
    };

    async function withFakeApi(fn: (base: string) => Promise<void>): Promise<void> {
      const server = http.createServer((req, res) => {
        req.resume();
        const body = routes[(req.url ?? "").split("?")[0] ?? ""];
        res.writeHead(body ? 200 : 404, { "content-type": "application/json" });
        res.end(JSON.stringify(body ?? { error: { code: "not_found", message: req.url } }));
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const { port } = server.address() as AddressInfo;
      try {
        await fn(`http://127.0.0.1:${port}`);
      } finally {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
    }

    it.each([
      ["atlas", ["atlas", "status", "pred_dl01"]],
      ["sume", ["sume", "status", SUME_JOB]],
    ])("%s status", async (_name, args) => {
      await withFakeApi(async (base) => {
        // An existing directory, as a caller collecting a job's files passes it.
        const outDir = path.join(tmp, "saved");
        fs.mkdirSync(outDir);
        const result = await execa(
          "node",
          ["--import", FAKE_MEDIA_CDN, CLI, ...args, "--download", "--output", outDir, "--json"],
          {
            reject: false,
            cwd: tmp,
            extendEnv: false,
            env: {
              ...env,
              ATLASCLOUD_API_KEY: "test-key-not-real",
              ATLASCLOUD_BASE_URL: `${base}/api/v1`,
              SUME_API_KEY: "test-key-not-real",
              SUME_BASE_URL: base,
            },
            timeout: SPAWN_TIMEOUT - 1_000,
          },
        );
        const out = envelope(result.stdout);
        expect(out.ok).toBe(true);
        const saved = fs.readdirSync(outDir).map((name) => path.join(outDir, name));
        expect(saved).toHaveLength(2);
        const listed = out.outputs.map((o: { path: string }) => path.resolve(tmp, o.path));
        expect(listed.sort()).toEqual(saved.sort());
      });
    });
  });

  it("records runs in the ledger and shows them with history", async () => {
    await run(["fal", "image", "--help"]); // help is not a run
    await run(["fal", "image", "a cat"], { FAL_KEY: "" });
    const list = await run(["history", "--json"]);
    expect(list.exitCode).toBe(0);
    const rows = envelope(list.stdout).data;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      command: "fal image",
      provider: "fal",
      ok: false,
      exit_code: 1, // plain runs keep exit 1; the class is in error.code
      error: { code: "MISSING_KEY" },
    });
    const show = await run(["history", "show", "last"]);
    expect(JSON.parse(show.stdout).id).toBe(rows[0].id);
    // rerun forwards --dry-run to the recorded command instead of spending again.
    const again = await run(["rerun", "last", "--dry-run", "--json"], {
      FAL_KEY: "test-key-not-real",
      HTTPS_PROXY: "http://127.0.0.1:9",
    });
    expect(again.exitCode).toBe(0);
    expect(envelope(again.stdout)).toMatchObject({ dry_run: true, command: "fal image" });
  });

  it("never records catalog commands, whose arguments carry review text", async () => {
    const review = await run(
      [
        "catalog",
        "review",
        "fal:bytedance/seedance-2.5/text-to-video",
        "--score",
        "4",
        "--text",
        "see https://cdn.example.com/a.mp4?X-Amz-Signature=abc123 from me@corp.example",
      ],
      { MULTIX_CATALOG_FILE: path.join(tmp, "notes.json") },
    );
    expect(review.exitCode).toBe(0);
    const ledger = path.join(tmp, "h.jsonl");
    expect(fs.existsSync(ledger) ? fs.readFileSync(ledger, "utf8") : "").toBe("");
  });

  it("offers catalog commands no dry-run or cost flags and no provider label", async () => {
    const help = await run(["catalog", "compare", "--help"]);
    expect(help.stdout).toContain("--json");
    for (const flag of ["--dry-run", "--estimate", "--max-cost", "--cost-policy"]) {
      expect(help.stdout).not.toContain(flag);
    }
    const bad = await run(["catalog", "show", "not-a-ref", "--json"], {
      MULTIX_CATALOG_FILE: path.join(tmp, "notes.json"),
    });
    expect(bad.exitCode).not.toBe(0);
    expect(envelope(bad.stdout).provider).toBeUndefined();
  });

  it("offers no cost flags on tooling commands and keeps their own --dry-run", async () => {
    const commands = [["check"], ["update"], ["models"], ["guide"], ["history", "list"], ["rerun"]];
    for (const cmd of commands) {
      const help = await run([...cmd, "--help"]);
      for (const flag of ["--estimate", "--max-cost", "--cost-policy"]) {
        expect(help.stdout, cmd.join(" ")).not.toContain(flag);
      }
    }
    expect((await run(["update", "--help"])).stdout).toContain("--dry-run");
    expect((await run(["check", "--help"])).stdout).not.toContain("--dry-run");
  });

  it("keeps exit 1 without --json but prints the code, hint and next steps", async () => {
    const result = await run(["fal", "image", "a cat"], { FAL_KEY: "" });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("code: MISSING_KEY (exit 3 with --json)");
    expect(result.stderr).toContain("next: multix check");
  });

  it("lists models by task as JSON and in the guide", async () => {
    const models = await run(["models", "--task", "speech", "--json"]);
    expect(models.exitCode).toBe(0);
    const rows = envelope(models.stdout).data;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r: { task: string }) => r.task === "speech")).toBe(true);
    const guide = await run(["guide"]);
    expect(guide.stdout).toContain("multix.result/v1");
  });
});
