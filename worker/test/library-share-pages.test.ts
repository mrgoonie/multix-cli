/** Public links on the dashboard: the form, the page that shows a new link once, and turning one off. */

import { describe, expect, it } from "vitest";
import { SETTINGS } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";
import { ORIGIN, hiddenField, newBrowser } from "./oauth-harness.js";

const SHARES = "/dashboard/library/shares";

async function setup() {
  const w = await librarySetup();
  await w.a.connect(SETTINGS);
  await w.a.seed("11111111-2222-4333-8444-555555555555", "<b>fox.png");
  await w.a.scan();
  const { browser } = w.a;
  const [file] = (await w.a.call("/library/assets")).body.assets;
  const text = async (path: string) => (await browser.request(path)).text();
  const csrf = hiddenField(await text(`/dashboard/library?file=${file.id}`), "csrf");
  const post = (fields: Record<string, string>) => browser.post(SHARES, { csrf, ...fields });
  const visit = (page: string) => {
    const url = /value="(https:[^"]+\/share\/[^"]+)"/.exec(page)?.[1] as string;
    return newBrowser(w.env, w.s3.fetch as never).request(url.slice(ORIGIN.length));
  };
  return { ...w, file, text, post, visit };
}

describe("public links on the dashboard", () => {
  it("makes a link from the details of a file and shows it once", async () => {
    const w = await setup();
    const details = await w.text(`/dashboard/library?file=${w.file.id}`);
    expect(details).toContain(`action="${SHARES}"`);
    expect(details).toContain('<option value="604800" selected>7 days</option>');
    const fields = { intent: "create", id: w.file.id, version: "1", title: "<i>Fox</i>" };
    const made = await w.post({ ...fields, expires_in_seconds: "604800", password: "" });
    expect(made.status).toBe(200);
    expect(made.headers.get("cache-control")).toBe("no-store");
    const page = await made.text();
    expect(page).toContain("Your link is ready");
    expect(page).not.toContain("<i>Fox</i>");
    const seen = await w.visit(page);
    const shown = await seen.text();
    expect(shown).toContain("&#60;b&#62;fox");
    expect(shown).not.toMatch(/<b>fox|<i>Fox/);

    const list = await w.text(SHARES);
    expect(list).toContain("&#60;i&#62;Fox");
    expect(list).not.toContain("/share/");
    expect(list).toMatch(/Until \d{4}-/);
  });

  it("turns a link off", async () => {
    const w = await setup();
    const made = await (await w.post({ intent: "create", id: w.file.id, follow: "true" })).text();
    const id = hiddenField(made, "share_id");
    const answer = await w.post({ intent: "revoke", share_id: id });
    expect(answer.headers.get("location")).toBe(`${SHARES}?notice=share-revoked`);
    expect((await w.visit(made)).status).toBe(404);
    const list = await w.text(`${SHARES}?notice=share-revoked`);
    expect(list).toContain("Turned off");
    expect(list).not.toContain('name="share_id"');
  });

  it("offers to share the open collection, and warns when the bucket is public", async () => {
    const w = await setup();
    const { body: col } = await w.a.call("/library/collections", {
      method: "POST",
      body: JSON.stringify({ name: "Spring" }),
    });
    const open = `/dashboard/library?collection_id=${col.id}`;
    const page = await w.text(open);
    expect(page).toContain("Share Spring with a link");
    expect(page).not.toContain("Your bucket also has a public address");
    const empty = await w.post({ intent: "create", collection_id: col.id });
    expect(empty.status).toBe(409);
    expect(await empty.text()).toContain("has no files yet");

    await w.a.connect({ ...SETTINGS, publicBaseUrl: "https://cdn.example.com" });
    expect(await w.text(open)).toContain("Your bucket also has a public address");
    const made = await w.post({ intent: "create", collection_id: col.id, follow: "true" });
    expect(await made.text()).toContain("Your bucket also has a public address");
  });

  it("refuses a form without the session's token, and speaks Vietnamese", async () => {
    const w = await setup();
    const forged = await w.a.browser.post(SHARES, { csrf: "x", intent: "create", id: w.file.id });
    expect(forged.status).toBe(403);
    expect(await w.text(`${SHARES}?lang=vi`)).toContain("Bạn chưa có liên kết công khai nào");
    const gone = await newBrowser(w.env, w.s3.fetch as never).request("/share/nothing?lang=vi");
    expect(gone.status).toBe(404);
    expect(await gone.text()).toContain("Liên kết này không hoạt động");
  });
});
