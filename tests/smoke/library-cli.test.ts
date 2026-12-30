/**
 * `multix library` through dist/cli.js, with a media library server on
 * loopback: a generation works with sync off or the server gone, and with
 * sync on its file is streamed to the link the server returned.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { execa } from "execa";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { QaRun } from "../../src/video-qa/types.js";
import { isolatedEnv } from "./child-env.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(here, "../../dist/cli.js");
const FAKE_TTS = pathToFileURL(path.resolve(here, "fixtures/fake-elevenlabs-fetch.mjs")).href;
const PIXEL = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);
const HERO = {
  id: `med_${"a1".repeat(16)}`,
  name: "hero shot.png",
  kind: "image",
  bytes: PIXEL.length,
  version: 3,
};
const MEDIA = `multix://media/${HERO.id}`;
const TAKE = {
  id: `med_${"b2".repeat(16)}`,
  name: "take.mp4",
  kind: "video",
  bytes: 4,
  version: 1,
};
const PINNED = `multix://media/${TAKE.id}@1`;
const REPORT: QaRun = {
  format: "multix.qa/v1",
  key: "c".repeat(64),
  sha256: createHash("sha256").update("take").digest("hex"),
  model: "gemini-decision-2",
  preset: "cinematic",
  rubric_version: "film-v1",
  created_at: "2026-01-01T00:00:00.000Z",
  duration_s: 1,
  fps: 24,
  adaptive: false,
  ranges: [{ start_s: 0, end_s: 1, decision: "keep", score: 8, scores: {}, defects: [] }],
  usage: { input_tokens: 100, output_tokens: 0, cost_usd: 0.00001, requests: 1 },
};
const KEY = "mxk_smoke_test_not_a_real_key";

describe("library (smoke)", { timeout: 30_000 }, () => {
  let tmp: string;
  let server: http.Server;
  let origin: string;
  let requests: { line: string; headers: http.IncomingHttpHeaders; body: Buffer }[];

  beforeEach(async () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-library-smoke-"));
    fs.mkdirSync(path.join(tmp, "scratch"));
    requests = [];
    server = http.createServer(async (req, res) => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(chunk as Buffer);
      requests.push({
        line: `${req.method} ${req.url}`,
        headers: req.headers,
        body: Buffer.concat(chunks),
      });
      const reply = (body: unknown) => {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify(body));
      };
      if (req.url === "/api/v1/me") {
        reply({ id: "gh-1", login: "octocat", api_key_scopes: ["library:write"] });
      } else if (req.url === "/api/v1/library/uploads") {
        const send = { method: "PUT", url: `${origin}/bucket/file`, headers: {}, expires_at: "" };
        reply({ id: "up_1", state: "pending", asset: null, send });
      } else if (req.url === "/api/v1/library/uploads/up_1/finish") {
        reply({ id: "med_1", ref: "multix://media/med_1", name: "x.mp3" });
      } else if (req.url?.startsWith("/api/v1/library/resolve?")) {
        const ref = new URL(req.url, origin).searchParams.get("ref") ?? "";
        if (ref === PINNED || ref === "@film/take@1") {
          return reply({ ref, pinned_ref: PINNED, asset: TAKE });
        }
        const kind = ref.endsWith("clip") ? "video" : "image";
        reply({ ref, pinned_ref: `${MEDIA}@3`, asset: { ...HERO, kind } });
      } else if (req.url?.startsWith(`/api/v1/library/assets/${TAKE.id}/qa?`)) {
        reply({ id: TAKE.id, version: 1, ref: PINNED, runs: [REPORT] });
      } else if (req.url === `/api/v1/library/assets/${TAKE.id}/download?version=1`) {
        reply({ asset: TAKE, url: `${origin}/bucket/take`, expires_at: "" });
      } else if (req.url === "/bucket/take") {
        res.writeHead(200).end("take");
      } else if (req.url === `/api/v1/library/assets/${HERO.id}/download?version=3`) {
        reply({ asset: HERO, url: `${origin}/bucket/hero?X-Amz-Signature=secret`, expires_at: "" });
      } else if (req.url === `/api/v1/library/assets/${HERO.id}/rerun`) {
        reply({ job_id: "job-1", status: "running" });
      } else if (req.url === "/api/v1/jobs/job-1") {
        const outputs = [{ name: "hero.png", url: `${origin}/bucket/new`, bytes: 1 }];
        reply({ job_id: "job-1", status: "succeeded", outputs });
      } else if (req.url?.startsWith("/bucket/hero")) {
        res.writeHead(200).end(PIXEL);
      } else {
        res.writeHead(200).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  const cli = (...args: string[]) =>
    execa("node", ["--import", FAKE_TTS, CLI, ...args], {
      cwd: tmp,
      env: {
        ...isolatedEnv(tmp),
        ELEVENLABS_API_KEY: "test-not-a-key",
        OPENROUTER_API_KEY: "test-not-a-key",
        TMPDIR: path.join(tmp, "scratch"),
        MULTIX_API_KEY: KEY,
        MULTIX_REMOTE_URL: origin,
        MULTIX_HISTORY: "",
        MULTIX_HISTORY_FILE: path.join(tmp, "history.jsonl"),
        MULTIX_LIBRARY_SYNC_FILE: path.join(tmp, "sync.json"),
      },
      extendEnv: false,
      reject: false,
    });
  const input = (ref: string) => ({
    input: "ref",
    ref,
    pinned_ref: `${MEDIA}@3`,
    asset_id: HERO.id,
    version: 3,
    name: HERO.name,
  });
  const edit = (ref: string, ...extra: string[]) =>
    cli(
      ...["openrouter", "image-to-image", "--prompt", `like ${ref}`, "--ref", ref],
      ...["--dry-run", "--json", ...extra],
    );
  const speak = (name: string) =>
    cli("elevenlabs", "tts", "--text", name, "--output", name, "--json");

  it("generates offline, and sends a run's file only while sync is on", async () => {
    const off = await speak("one.mp3");
    expect(off.exitCode, off.stdout).toBe(0);
    expect(requests).toEqual([]);

    const on = await cli("library", "sync", "on", "--json");
    expect(JSON.parse(on.stdout)).toMatchObject({
      ok: true,
      data: { enabled: true, account: "octocat", synced: 0, waiting: 0 },
    });
    const synced = await speak("two.mp3");
    expect(synced.exitCode, synced.stderr).toBe(0);
    expect(JSON.parse(synced.stdout).ok).toBe(true);
    const bytes = fs.readFileSync(path.join(tmp, "two.mp3"));
    const put = requests.find((r) => r.line === "PUT /bucket/file");
    expect(put?.body).toEqual(bytes);
    expect(put?.headers["content-length"]).toBe(String(bytes.length));
    expect(put?.headers["transfer-encoding"]).toBeUndefined();
    // The API key goes to the server, never to the storage service.
    expect(put?.headers.authorization).toBeUndefined();
    const announced = requests.find((r) => r.line.endsWith("/uploads"))?.body.toString() ?? "{}";
    expect(JSON.parse(announced)).toMatchObject({
      name: "two.mp3",
      source: "synced",
      sha256: createHash("sha256").update(bytes).digest("hex"),
      provider: "elevenlabs",
    });
    expect(announced).not.toContain(tmp);

    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    const unreachable = await speak("three.mp3");
    expect(unreachable.exitCode).toBe(0);
    expect(JSON.parse(unreachable.stdout).ok).toBe(true);
    expect(unreachable.stderr).toMatch(/saved here but not in your media library yet/);
    expect(unreachable.stderr).not.toContain(KEY);
    const status = JSON.parse((await cli("library", "sync", "status", "--json")).stdout);
    expect(status.data.profiles).toMatchObject([{ synced: 1, waiting: 1, enabled: true }]);
  });

  it("uploads the files it is given and refuses a missing one before sending any", async () => {
    fs.writeFileSync(path.join(tmp, "a.png"), "A");
    const missing = await cli("library", "upload", "a.png", "nope.png", "--json");
    expect(JSON.parse(missing.stdout).error.code).toBe("NOT_FOUND");
    expect(requests).toEqual([]);
    const done = await cli("library", "upload", "a.png", "--json");
    expect(JSON.parse(done.stdout)).toMatchObject({
      ok: true,
      data: { files: [{ path: "a.png", sent: true, asset: { id: "med_1" } }] },
    });
  });

  it("gives a command the library file a reference names, and keeps the reference", async () => {
    const run = await edit("@summer/hero");
    expect(run.exitCode, run.stdout).toBe(0);
    const { media_inputs, request } = JSON.parse(run.stdout);
    expect(media_inputs).toEqual([input("@summer/hero")]);
    // The provider would get the image itself; the prompt stays as it was written.
    const body = JSON.stringify(request.body);
    expect(body).toContain('"type":"image_url"');
    expect(body).toContain("like @summer/hero");
    const history = fs.readFileSync(path.join(tmp, "history.jsonl"), "utf8");
    expect(JSON.parse(history)).toMatchObject({ media_inputs: [input("@summer/hero")] });
    expect(JSON.parse(history).argv).toContain("@summer/hero");
    for (const text of [run.stdout, history]) expect(text).not.toMatch(/X-Amz|multix-media-/);
    // The key goes to the server only, never to the bucket.
    const fetched = requests.find((r) => r.line.startsWith("GET /bucket/hero"));
    expect(fetched?.headers.authorization).toBeUndefined();
    expect(fs.readdirSync(path.join(tmp, "scratch"))).toEqual([]);
  });

  it("gives an option that takes a URL a link, also through generate", async () => {
    const run = await cli(
      ...["generate", "video", "waves", "--provider", "openrouter", "--image", MEDIA],
      ...["--dry-run", "--json"],
    );
    expect(run.exitCode, run.stdout).toBe(0);
    const { media_inputs, request } = JSON.parse(run.stdout);
    expect(media_inputs).toMatchObject([{ ref: MEDIA, version: 3 }]);
    expect(JSON.stringify(request.body)).toContain(`${origin}/bucket/hero`);
    expect(run.stdout).not.toContain("secret");
  });

  it("reads the same QA run by pinned reference, alias or versioned ID without downloading", async () => {
    for (const args of [[PINNED], ["@film/take@1"], [TAKE.id, "--version", "1"]]) {
      requests.length = 0;
      const result = await cli(
        "video",
        "qa-history",
        ...args,
        "--key",
        REPORT.key,
        "--limit",
        "1",
        "--detail",
        "full",
        "--json",
      );
      expect(result.exitCode, result.stdout).toBe(0);
      expect(JSON.parse(result.stdout).data).toEqual({
        id: TAKE.id,
        version: 1,
        ref: PINNED,
        runs: [REPORT],
      });
      expect(requests.map(({ line }) => line.split("?")[0])).toEqual([
        ...(args[0]?.startsWith("@") ? ["GET /api/v1/library/resolve"] : []),
        `GET /api/v1/library/assets/${TAKE.id}/qa`,
      ]);
      const query = new URLSearchParams(requests.at(-1)?.line.split("?")[1]);
      expect(Object.fromEntries(query)).toEqual({
        version: "1",
        key: REPORT.key,
        limit: "1",
        detail: "full",
      });
    }
  });

  it("reads QA sidecars beside a local video even when its path looks like an alias", async () => {
    fs.mkdirSync(path.join(tmp, "@film"));
    const local = "@film/take.mp4";
    fs.writeFileSync(path.join(tmp, local), "take");
    fs.writeFileSync(path.join(tmp, `${local}.${REPORT.key}.qa.json`), JSON.stringify(REPORT));
    const result = await cli("video", "qa-history", local, "--detail", "full", "--json");
    expect(JSON.parse(result.stdout).data).toEqual({ ref: local, runs: [REPORT] });
    expect(requests).toEqual([]);
  });

  it("still downloads the pinned video for a judge request", async () => {
    const result = await cli("video", "judge", PINNED, "--dry-run", "--json");
    expect(result.exitCode, result.stdout).toBe(0);
    expect(JSON.parse(result.stdout).request.body.input).toMatchObject([{ type: "video" }]);
    expect(requests.map(({ line }) => line)).toContain("GET /bucket/take");
  });

  it("refuses a file the input does not take before downloading or sending anything", async () => {
    const wrong = await edit("@summer/clip");
    expect(JSON.parse(wrong.stdout).error.message).toMatch(
      /takes image, and hero shot.png is video/,
    );
    const broken = await edit("multix://media/nope");
    expect(JSON.parse(broken.stdout).error.message).toMatch(/Not a media reference/);
    expect(requests.filter((r) => !r.line.includes("/library/resolve"))).toEqual([]);
  });

  it("has the server make a file again, with its own price check, and waits for it", async () => {
    const run = await cli(
      ...["library", "rerun", `${MEDIA}@3`, "--set", "seed=8", "--set", "raw=true"],
      ...["--unset", "style", "--input", "ref=@summer/a", "--input", `ref=${MEDIA}`],
      ...["--max-cost", "0.5", "--idempotency-key", "k1", "--json"],
    );
    expect(run.exitCode, run.stdout).toBe(0);
    expect(JSON.parse(run.stdout).data).toMatchObject({
      job_id: "job-1",
      status: "succeeded",
      outputs: [{ name: "hero.png" }],
    });
    expect(JSON.parse(requests[0]?.body.toString() ?? "{}")).toEqual({
      version: 3,
      options: { seed: "8", raw: true, style: null },
      inputs: { ref: ["@summer/a", MEDIA] },
      max_cost_usd: 0.5,
      idempotency_key: "k1",
      wait_seconds: 30,
    });
    const wrong = await cli("library", "rerun", MEDIA, "--set", "seed", "--json");
    expect(JSON.parse(wrong.stdout).error.message).toContain("name=value");
    expect(requests).toHaveLength(2);
  });

  it("refuses an option without a value before anything is sent", async () => {
    const refused = async (...args: string[]) => {
      const { stdout } = await cli("library", ...args, "--json");
      return JSON.parse(stdout).error.message;
    };
    expect(await refused("shares", "create", MEDIA, "--title", "")).toContain("--title is empty");
    expect(await refused("list", "--url=")).toContain("--url is empty");
    expect(await refused("get", "")).toContain("is empty");
    expect(await refused("shares", "create", MEDIA, "--title", "--follow")).toContain(
      "--title has no value: --follow comes right after it",
    );
    // A lost plan would turn the deletion into a new preview, or take the flag as the plan.
    const purge = ["trash", "purge", MEDIA] as const;
    expect(await refused(...purge, "--plan", "")).toContain("--plan is empty");
    expect(await refused(...purge, "--plan", "--skip-wait")).toContain("--plan has no value");
    expect(await refused("cleanup", "--project", "", "--plan", "p")).toContain(
      "--project is empty",
    );
    expect(requests).toEqual([]);
  });

  it("prefers a local file that is really there", async () => {
    fs.mkdirSync(path.join(tmp, "@assets"));
    fs.writeFileSync(path.join(tmp, "@assets/hero.png"), PIXEL);
    const run = await edit("@assets/hero.png");
    expect(run.exitCode, run.stdout).toBe(0);
    expect(requests).toEqual([]);
  });
});
