import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  type HistoryEntry,
  appendHistory,
  findHistory,
  newHistoryId,
  parseSince,
  readHistory,
  redactArgv,
} from "../../../src/agent/history-store.js";
import type { CostReceipt } from "../../../src/budget/cost-receipt.js";
import { historyStats } from "../../../src/commands/agent/history-command.js";

function entry(over: Partial<HistoryEntry>): HistoryEntry {
  return {
    v: 1,
    id: newHistoryId(),
    ts: new Date().toISOString(),
    duration_ms: 1000,
    cwd: "/tmp",
    version: "0.0.0",
    command: "fal image",
    provider: "fal",
    argv: ["fal", "image", "a cat"],
    ok: true,
    exit_code: 0,
    ...over,
  };
}

describe("redactArgv", () => {
  it("hides values of secret-looking options in both forms", () => {
    expect(redactArgv(["run", "--api-key", "sk-1", "--token=abc", "--prompt", "hi"])).toEqual([
      "run",
      "--api-key",
      "[redacted]",
      "--token=[redacted]",
      "--prompt",
      "hi",
    ]);
  });
});

describe("redactArgv URLs and ids", () => {
  it("hides signed URL queries but keeps image ids and plain URLs", () => {
    expect(
      redactArgv([
        "--image",
        "https://bucket.s3.amazonaws.com/a.png?X-Amz-Signature=abc&X-Amz-Expires=60",
        "--image-key",
        "img-123",
        "--ref",
        "https://example.com/a.png",
      ]),
    ).toEqual([
      "--image",
      "https://bucket.s3.amazonaws.com/a.png?[redacted]",
      "--image-key",
      "img-123",
      "--ref",
      "https://example.com/a.png",
    ]);
  });
});

describe("redactArgv credentials in URLs", () => {
  const leaks = (argv: string[]) => {
    const text = JSON.stringify(redactArgv(argv));
    return ["LEAK", "SECRET"].filter((s) => text.includes(s));
  };

  it("redacts token queries under any credential-like name", () => {
    expect(
      redactArgv([
        "--image-url",
        "https://x.example.com/a.png?auth=SECRET1",
        "--ref",
        "https://cdn.example.com/b.png?access_token=SECRET2&w=10",
        "--ref",
        "https://acct.blob.core.windows.net/c/d.png?sv=2024-01-01&sr=b&se=2026&sp=r&sig=SECRET3",
        "--ref",
        "https://d111.cloudfront.net/e.png?Policy=SECRET4&Key-Pair-Id=K1&Signature=SECRET5",
        "--ref",
        "https://storage.googleapis.com/b/f.png?X-Goog-Credential=SECRET6&X-Goog-Signature=S",
        "--ref",
        "https://x.example.com/g.png?credential=SECRET7",
        "--ref",
        "https://x.example.com/h.png?jwt=SECRET8",
        "--ref",
        "https://x.example.com/i.png?session_id=SECRET9",
        "--ref",
        "https://x.example.com/j.png?api%5Fkey=SECRET10",
      ]),
    ).toEqual([
      "--image-url",
      "https://x.example.com/a.png?[redacted]",
      "--ref",
      "https://cdn.example.com/b.png?[redacted]",
      "--ref",
      "https://acct.blob.core.windows.net/c/d.png?[redacted]",
      "--ref",
      "https://d111.cloudfront.net/e.png?[redacted]",
      "--ref",
      "https://storage.googleapis.com/b/f.png?[redacted]",
      "--ref",
      "https://x.example.com/g.png?[redacted]",
      "--ref",
      "https://x.example.com/h.png?[redacted]",
      "--ref",
      "https://x.example.com/i.png?[redacted]",
      "--ref",
      "https://x.example.com/j.png?[redacted]",
    ]);
  });

  it("redacts the joined --flag=<url> form", () => {
    expect(
      redactArgv([
        "--image-url=https://b.s3.amazonaws.com/a.png?X-Amz-Signature=LEAK&X-Amz-Expires=60",
      ]),
    ).toEqual(["--image-url=https://b.s3.amazonaws.com/a.png?[redacted]"]);
  });

  it("redacts fragment tokens, userinfo and queries after a space in the path", () => {
    expect(
      redactArgv([
        "https://r2.example.com/b.png#access_token=LEAK1",
        "https://cdn.example.com/my photo.png?sig=LEAK2",
        "https://user:LEAK3@x.com/a.png",
        "--input=ftp://u:LEAK4@files.example.com/a.wav",
      ]),
    ).toEqual([
      "https://r2.example.com/b.png?[redacted]",
      "https://cdn.example.com/my photo.png?[redacted]",
      "https://[redacted]@x.com/a.png",
      "--input=ftp://[redacted]@files.example.com/a.wav",
    ]);
  });

  it("redacts URLs inside text arguments such as a prompt", () => {
    const [prompt] = redactArgv([
      "compare https://a.example/x.png?token=LEAK1 with https://u:LEAK2@b.example/y.png now",
    ]);
    expect(prompt).toBe(
      "compare https://a.example/x.png?[redacted] with https://[redacted]@b.example/y.png now",
    );
    expect(leaks(["see https://a.example/my file.png?X-Amz-Signature=LEAK3 ok"])).toEqual([]);
  });

  it("keeps plain queries so rerun can replay them", () => {
    const argv = [
      "--url",
      "https://www.youtube.com/watch?v=abc123&t=10",
      "--ref=https://example.com/a.png?w=512&format=png",
      "a prompt with ?question=marks",
    ];
    expect(redactArgv(argv)).toEqual(argv);
  });
});

describe("parseSince", () => {
  it("parses relative ages and ISO dates", () => {
    expect(parseSince("2h", 10_000_000)).toBe(10_000_000 - 7_200_000);
    expect(parseSince("2026-01-01T00:00:00Z")).toBe(Date.parse("2026-01-01T00:00:00Z"));
    expect(() => parseSince("yesterday")).toThrow(/Invalid --since/);
    // Longer than any run can be old: every run, and still a date.
    for (const age of ["99999999999d", `${"9".repeat(400)}w`]) {
      expect(new Date(parseSince(age)).toISOString()).toBe("1970-01-01T00:00:00.000Z");
    }
  });
});

describe("history file", () => {
  let dir: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "multix-history-"));
    process.env.MULTIX_HISTORY = "1";
    process.env.MULTIX_HISTORY_FILE = path.join(dir, "h.jsonl");
  });
  afterEach(() => {
    process.env.MULTIX_HISTORY = "0";
    Reflect.deleteProperty(process.env, "MULTIX_HISTORY_FILE");
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it("appends entries, skips malformed lines, and finds by id, prefix and last-N", () => {
    const a = entry({ id: "h_aaa1" });
    const b = entry({ id: "h_bbb2", ok: false, exit_code: 4 });
    appendHistory(a);
    fs.appendFileSync(path.join(dir, "h.jsonl"), "not json\n");
    appendHistory(b);
    const all = readHistory();
    expect(all.map((e) => e.id)).toEqual(["h_aaa1", "h_bbb2"]);
    expect(findHistory("last")?.id).toBe("h_bbb2");
    expect(findHistory("last-2")?.id).toBe("h_aaa1");
    expect(findHistory("h_aaa")?.id).toBe("h_aaa1");
    expect(findHistory("h_zzz")).toBeUndefined();
    if (process.platform !== "win32") {
      expect(fs.statSync(path.join(dir, "h.jsonl")).mode & 0o777).toBe(0o600);
    }
  });

  it("skips valid JSON lines that are not entries (null, arrays, scalars, missing id or ts)", () => {
    const file = path.join(dir, "h.jsonl");
    const lines = [
      "null",
      "[]",
      "42",
      '"text"',
      "{}",
      JSON.stringify({ id: 1, ts: "2026-10-27T10:00:00.000Z" }),
      JSON.stringify({ id: "h_no_ts" }),
    ];
    fs.writeFileSync(file, `${lines.join("\n")}\n`);
    appendHistory(entry({ id: "h_ok1" }));
    expect(readHistory().map((e) => e.id)).toEqual(["h_ok1"]);
    expect(findHistory("last")?.id).toBe("h_ok1");
  });

  it("writes nothing when MULTIX_HISTORY=0", () => {
    process.env.MULTIX_HISTORY = "0";
    appendHistory(entry({}));
    expect(fs.existsSync(path.join(dir, "h.jsonl"))).toBe(false);
  });
});

describe("historyStats", () => {
  it("aggregates success rate, durations, cost, credits and tokens; skips dry runs", () => {
    const rows = historyStats(
      [
        entry({ duration_ms: 1000, usage: { cost_usd: 0.003 } }),
        entry({ duration_ms: 3000, ok: false, usage: { cost_usd: 0.001, credits: 5 } }),
        entry({
          provider: "gemini",
          model: "gemini-x",
          usage: { tokens: { input: 10, output: 5 } },
        }),
        entry({ dry_run: true }),
      ],
      "provider",
    );
    expect(rows[0]).toMatchObject({
      provider: "fal",
      runs: 2,
      success_rate: 0.5,
      cost_usd: 0.004,
      credits: 5,
    });
    expect(rows[1]).toMatchObject({ provider: "gemini", runs: 1, tokens: 15 });
  });

  it("counts a task's credits once across its submit run and a later status run", () => {
    const receipt = (role: "charge" | "observation", at: string): CostReceipt => ({
      schema: "multix.cost/v1",
      operation_id: "runway:t1",
      role,
      status: "unknown",
      currency: "USD",
      provider_reported: { cost_usd: null, credits: 40 },
      actual_usd: null,
      actual_source: null,
      variance_usd: null,
      at,
    });
    const rows = historyStats(
      [
        entry({ usage: { credits: 40 }, cost: receipt("charge", "2026-10-28T10:00:00.000Z") }),
        entry({ usage: { credits: 40 }, cost: receipt("observation", "2026-10-28T10:05:00.000Z") }),
        // An entry written before receipts existed keeps its own credits.
        entry({ usage: { credits: 2 } }),
      ],
      "provider",
    );
    expect(rows[0]).toMatchObject({ provider: "fal", runs: 3, credits: 42 });
  });

  it("counts a job's cost once across ledger entries written before receipts", () => {
    const rows = historyStats(
      [
        entry({ provider_ids: ["req_1"], usage: { cost_usd: 3, credits: 12 } }),
        entry({
          provider_ids: ["req_1"],
          command: "fal status",
          usage: { cost_usd: 3, credits: 12 },
        }),
      ],
      "provider",
    );
    expect(rows[0]).toMatchObject({ provider: "fal", runs: 2, cost_usd: 3, credits: 12 });
  });

  it("puts a task's credits on its submit's bucket, not again on its status run's", () => {
    const receipt = (role: "charge" | "observation", at: string): CostReceipt => ({
      schema: "multix.cost/v1",
      operation_id: "runway:t1",
      role,
      status: "unknown",
      currency: "USD",
      provider_reported: { cost_usd: null, credits: 40 },
      actual_usd: null,
      actual_source: null,
      variance_usd: null,
      at,
    });
    const rows = historyStats(
      [
        entry({ usage: { credits: 40 }, cost: receipt("charge", "2026-10-28T10:00:00.000Z") }),
        entry({
          command: "fal status",
          usage: { credits: 40 },
          cost: receipt("observation", "2026-10-28T10:05:00.000Z"),
        }),
      ],
      "command",
    );
    expect(rows.map((r) => [r.command, r.credits])).toEqual([
      ["fal image", 40],
      ["fal status", undefined],
    ]);
  });
  it("puts a task's USD on its submit's bucket, not again on its status run's", () => {
    const rows = historyStats(
      [
        entry({ provider_ids: ["req_1"], usage: { cost_usd: 3 } }),
        entry({ provider_ids: ["req_1"], command: "fal status", usage: { cost_usd: 3 } }),
      ],
      "command",
    );
    expect(rows.map((r) => [r.command, r.cost_usd])).toEqual([
      ["fal image", 3],
      ["fal status", undefined],
    ]);
  });
});
