/** The prompt library tab of the dashboard: links and forms, untrusted text, no script needed. */

import { describe, expect, it } from "vitest";
import { librarySetup } from "./library-rest.js";
import { ORIGIN, hiddenField } from "./oauth-harness.js";

const PATH = "/dashboard/prompts";
const EVIL = '"><script>alert(1)</script>';

const recipe = (change: Record<string, unknown> = {}) => ({
  format: 1,
  title: "Neon street portrait",
  summary: "Rainy night",
  kind: "prompt",
  modality: "image",
  style: { lighting: "neon rim light", palette: ["cyan", "magenta"] },
  variables: [{ name: "subject", description: "who", default: "a courier" }],
  prompts: [
    { target: "generic", prompt: "{subject} in a rainy neon street", negative: "blur" },
    { target: "some-model", prompt: "{subject}, neon", params: { "aspect-ratio": "16:9" } },
  ],
  facets: { styles: ["cyberpunk"], use_cases: ["poster"], techniques: [], moods: ["moody"] },
  models: ["some-model"],
  tags: ["night"],
  source: {
    type: "social",
    platform: "X",
    author: "Ada",
    url: "https://social.example.com/p/1",
    fetched_at: "2026-12-30T00:00:00Z",
  },
  ...change,
});

async function setup() {
  const w = await librarySetup();
  const { browser, call } = w.a;
  const add = async (body: unknown, examples?: string[]): Promise<string> =>
    (await call("/prompts", { method: "POST", body: JSON.stringify({ recipe: body, examples }) }))
      .body.id;
  const open = async (path: string) => {
    const response = await browser.request(path);
    return { status: response.status, headers: response.headers, html: await response.text() };
  };
  const csrf = hiddenField((await open("/dashboard")).html, "csrf");
  const submit = async (path: string, fields: Record<string, string>, token = csrf) => {
    const response = await browser.post(path, { csrf: token, ...fields });
    const to = response.headers.get("location");
    return { status: response.status, to, html: to ? "" : await response.text() };
  };
  return { ...w, add, open, submit };
}

describe("the prompt library on the dashboard", () => {
  it("says how to save one, lists, filters and pages", async () => {
    const w = await setup();
    const empty = await w.open(PATH);
    expect(empty.status).toBe(200);
    expect(empty.html).toContain("No prompts yet");
    expect(empty.html).toContain(`href="${PATH}" aria-current="page"`);

    for (let i = 0; i < 21; i++) await w.add(recipe({ title: `Entry ${i}` }));
    await w.add(recipe({ title: "Quiet forest", facets: { styles: ["watercolor"] } }));
    const all = await w.open(PATH);
    expect(all.html).toContain("22 entries");
    expect(all.html).toContain(`href="${PATH}?offset=20"`);
    const second = await w.open(`${PATH}?offset=20`);
    expect(second.html.match(/<li class="card">/g)).toHaveLength(2);
    expect(second.html).toContain(`rel="prev" href="${PATH}"`);

    const found = await w.open(`${PATH}?q=quiet&style=Watercolor&kind=&mood=`);
    expect(found.html).toContain("1 entry");
    expect(found.html).toContain("Quiet forest");
    expect((await w.open(`${PATH}?style=noir`)).html).toContain("No prompt matches");
    const invalid = await w.open(`${PATH}?kind=nope`);
    expect(invalid.status).toBe(400);
    expect(invalid.html).toContain("Some of the filters are not valid");
    expect((await w.open(`${PATH}?lang=vi`)).html).toContain("Thư viện prompt");
  });

  it("shows an entry, fills its variables and escapes all of its text", async () => {
    const w = await setup();
    const id = await w.add(
      recipe({
        title: EVIL,
        summary: EVIL,
        tags: ["night"],
        source_prompt: EVIL,
        style: { subject: EVIL },
        source: {
          type: "web",
          url: "http://plain.example.com/p",
          author: EVIL,
          fetched_at: "2026-12-30T00:00:00Z",
        },
      }),
      ["https://example.com/a.png", `multix://media/med_${"a".repeat(32)}`],
    );
    const { html, headers } = await w.open(`${PATH}/${id}`);
    expect(html).not.toContain("<script>alert");
    expect(html).toContain("&#60;script&#62;alert(1)");
    expect(html).toContain("{subject} in a rainy neon street");
    expect(html).not.toContain('href="http://plain.example.com/p"');
    expect(html).toContain('href="https://example.com/a.png"');
    expect(html).toContain(`href="/dashboard/library?file=med_${"a".repeat(32)}"`);
    expect(html).toContain("data-copy");
    expect(headers.get("content-security-policy")).not.toContain("'unsafe-eval'");

    const filled = await w.submit(`${PATH}/${id}`, {
      intent: "render",
      target: "some-model",
      var_subject: "<b>a fox</b>",
    });
    expect(filled.status).toBe(200);
    expect(filled.html).toContain("<pre>&#60;b&#62;a fox&#60;/b&#62;, neon</pre>");
    const fallback = await w.submit(`${PATH}/${id}`, { intent: "render", var_subject: "" });
    expect(fallback.html).toContain("<pre>a courier in a rainy neon street</pre>");
    const long = await w.submit(`${PATH}/${id}`, {
      intent: "render",
      var_subject: "x".repeat(4001),
    });
    expect(long.status).toBe(400);
  });

  it("changes title and tags, and deletes only after a confirmation", async () => {
    const w = await setup();
    const id = await w.add(recipe());
    const saved = await w.submit(`${PATH}/${id}`, {
      intent: "edit",
      title: "Renamed",
      tags: "Rainy Night, ,neon",
    });
    expect(saved.to).toBe(`${PATH}/${id}?notice=prompt-saved`);
    const entry = (await w.a.call(`/prompts/${id}`)).body.recipe;
    expect(entry).toMatchObject({ title: "Renamed", tags: ["rainy-night", "neon"] });
    expect(entry.summary).toBe("Rainy night");
    const untitled = await w.submit(`${PATH}/${id}`, { intent: "edit", title: " ", tags: "" });
    expect(untitled.status).toBe(400);

    const ask = await w.open(`${PATH}/${id}?confirm=delete`);
    expect(ask.html).toContain("This cannot be undone");
    expect((await w.submit(`${PATH}/${id}`, { intent: "delete" })).status).toBe(400);
    expect((await w.submit(`${PATH}/${id}`, { intent: "delete" }, "wrong")).status).toBe(403);
    expect((await w.open(`${PATH}/${id}`)).status).toBe(200);
    const gone = await w.submit(`${PATH}/${id}`, { intent: "delete", confirm: "true" });
    expect(gone.to).toBe(`${PATH}?notice=prompt-deleted`);
    expect((await w.open(`${PATH}/${id}`)).status).toBe(404);
  });

  it("keeps each account to its own entries and asks signed-out visitors to sign in", async () => {
    const w = await setup();
    const id = await w.add(recipe());
    const other = await w.account({ id: 2, login: "hubot" });
    expect((await other.browser.request(`${PATH}/${id}`)).status).toBe(404);
    expect(await (await other.browser.request(PATH)).text()).toContain("No prompts yet");
    const { createWorker } = await import("../src/index.js");
    const out = await createWorker().fetch?.(
      new Request(`${ORIGIN}${PATH}`) as never,
      w.env as never,
      { waitUntil() {}, passThroughOnException() {} } as never,
    );
    expect(out?.status).toBe(303);
    expect(out?.headers.get("location")).toBe("/dashboard");
  });
});
