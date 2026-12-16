import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { discardDownloadTemp, openDownloadTemp } from "../../../src/core/download-temp.js";
import { downloadToFile } from "../../../src/core/http-client.js";

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "multix-dltemp-"));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(tmp, { recursive: true, force: true });
});

const parts = () => fs.readdirSync(tmp).filter((n) => n.endsWith(".part"));

describe("download temp files", () => {
  it("discardDownloadTemp closes the open handle before it deletes the file", () => {
    const part = path.join(tmp, "a.bin.1-2-x.part");
    const temp = openDownloadTemp(part);
    expect(fs.existsSync(part)).toBe(true); // created synchronously, before any data
    const calls: string[] = [];
    const closeSync = fs.closeSync;
    const rmSync = fs.rmSync;
    vi.spyOn(fs, "closeSync").mockImplementation((fd) => {
      calls.push("close");
      closeSync(fd);
    });
    vi.spyOn(fs, "rmSync").mockImplementation((p, o) => {
      calls.push("rm");
      rmSync(p, o);
    });
    discardDownloadTemp(part);
    expect(calls).toEqual(["close", "rm"]);
    expect(fs.existsSync(part)).toBe(false);
    temp.release();
  });

  it("a discarded stream fails its writes and never closes the descriptor again", async () => {
    const part = path.join(tmp, "b.bin.1-2-x.part");
    const { stream, release } = openDownloadTemp(part);
    const close = vi.spyOn(fs, "close");
    discardDownloadTemp(part);
    const failed = new Promise<NodeJS.ErrnoException>((resolve) => stream.once("error", resolve));
    stream.write("late bytes");
    expect((await failed).code).toBe("ERR_DOWNLOAD_DISCARDED");
    if (!stream.closed) await new Promise((r) => stream.once("close", r));
    expect(close).not.toHaveBeenCalled();
    release();
  });

  it("downloadToFile has created its temp file once it asks for more of the body, and a discard mid-download leaves nothing", async () => {
    const dest = path.join(tmp, "clip.mp4");
    fs.writeFileSync(dest, "OLD");
    let whenAskedForMore: string[] = [];
    let pulls = 0;
    const fetch = async () =>
      new Response(
        new ReadableStream({
          async pull(c) {
            pulls++;
            if (pulls === 1) {
              c.enqueue(new TextEncoder().encode("PART"));
              return;
            }
            // The smoke tests signal at this point: the temp file must exist already.
            whenAskedForMore = parts();
            await new Promise((r) => setTimeout(r, 20));
            // What a signal handler does before it exits.
            for (const n of parts()) discardDownloadTemp(path.join(tmp, n));
            expect(parts()).toEqual([]);
            c.enqueue(new TextEncoder().encode("MORE"));
            c.close();
          },
        }),
      );
    await expect(downloadToFile("https://a.test/f", { dest, fetch })).rejects.toMatchObject({
      code: "ERR_DOWNLOAD_DISCARDED",
    });
    expect(whenAskedForMore).toHaveLength(1);
    expect(fs.readdirSync(tmp)).toEqual(["clip.mp4"]);
    expect(fs.readFileSync(dest, "utf8")).toBe("OLD");
  });
});
