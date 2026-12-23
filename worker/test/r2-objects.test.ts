/** R2Client reading and writing objects, against a mock S3 that checks every signature. */

import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { R2Client, parseObjectList } from "../src/storage/r2-client.js";
import { mockFetch, route } from "./helpers.js";
import { S3_KEYS, SETTINGS } from "./library-helpers.js";
import { mockS3 } from "./mock-s3.js";
import { testClock } from "./usage-sql.js";

const sha256 = (body: string) => createHash("sha256").update(body).digest("hex");

function setup(pageSize?: number) {
  const clock = testClock(Date.now());
  const s3 = mockS3({ ...S3_KEYS, now: clock.now, pageSize });
  return { clock, s3, client: new R2Client({ ...SETTINGS, fetch: s3.fetch as never }) };
}

describe("R2Client objects", () => {
  it("lists a prefix page by page, with names that need escaping", async () => {
    const { s3, client } = setup(2);
    const names = ["a&b <1>.png", "it's (1)!*+.png", "ảnh mèo.png", "z z.png"];
    for (const name of names) s3.seed(`media/p/${name}`, name);
    s3.seed("media/pq/other.png");
    const seen: string[] = [];
    let startAfter: string | undefined;
    for (let pages = 1; ; pages++) {
      const page = await client.listObjects("media", "p/", { startAfter });
      seen.push(...page.objects.map((o) => o.key.slice(2)));
      if (!page.truncated) {
        expect(pages).toBe(2);
        break;
      }
      startAfter = page.objects.at(-1)?.key;
    }
    expect(seen.sort()).toEqual([...names].sort());
  });

  it("refuses an answer that is not a listing of the prefix", async () => {
    expect(parseObjectList("<html>sign in</html>")).toBeUndefined();
    const entry = (key: string) =>
      `<ListBucketResult><IsTruncated>false</IsTruncated><Contents><Key>${key}</Key><Size>1</Size></Contents></ListBucketResult>`;
    for (const body of [
      "<html></html>",
      entry("other/x"),
      entry("%E0%A4%A").replace("<Is", "<EncodingType>url</EncodingType><Is"),
    ]) {
      const s3 = mockFetch(route("GET", /./, () => new Response(body)));
      const client = new R2Client({ ...SETTINGS, fetch: s3.fetch });
      await expect(client.listObjects("media", "p/")).rejects.toThrow("UnexpectedListResponse");
    }
  });

  it("describes one object, and answers null when it is not there", async () => {
    const { s3, client } = setup();
    s3.seed("media/p/a b.png", "PIXELS", "image/png");
    expect(await client.headObject("media", "p/a b.png")).toMatchObject({
      bytes: 6,
      mime: "image/png",
      sha256: null,
    });
    expect(await client.headObject("media", "p/none.png")).toBeNull();
    s3.failWith(() => new Response(null, { status: 403 }));
    await expect(client.headObject("media", "p/a b.png")).rejects.toThrow("403");
  });

  it("reads a byte range", async () => {
    const { s3, client } = setup();
    s3.seed("media/p/a.txt", "0123456789");
    const part = await client.getObject("media", "p/a.txt", { start: 2, end: 4 });
    expect([part.status, await part.text()]).toEqual([206, "234"]);
    expect(await (await client.getObject("media", "p/a.txt")).text()).toBe("0123456789");
  });

  it("gives an upload link that takes only the promised bytes, and only until it expires", async () => {
    const { s3, clock, client } = setup();
    const object = { bytes: 6, mime: "image/png", sha256: sha256("PIXELS") };
    const { url, headers } = await client.presignPut("media", "p/a b.png", object, 60);
    expect(url).not.toContain(S3_KEYS.secretAccessKey);
    const put = (body: string, sent = headers) =>
      s3.fetch(url, { method: "PUT", body, headers: sent }).then((r) => r.status);
    expect(await put("PIXELS and more")).toBe(400);
    expect(await put("pixels")).toBe(400);
    expect(await put("PIXELS", { ...headers, "content-type": "text/html" })).toBe(403);
    expect(s3.objects.size).toBe(0);
    expect(await put("PIXELS")).toBe(200);
    expect(await client.headObject("media", "p/a b.png")).toMatchObject({
      bytes: 6,
      sha256: sha256("PIXELS"),
    });
    clock.advance(120_000);
    expect(await put("PIXELS")).toBe(403);
  });
});
