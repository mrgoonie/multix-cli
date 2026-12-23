/** Runs started from the dashboard: from a file to its command or workflow, the form and the run's page. */

import { describe, expect, it } from "vitest";
import { WORKFLOW_FILE } from "../src/skills/workflow-manifest.js";
import { runsSetup, send } from "./library-runs.js";
import { hiddenField } from "./oauth-harness.js";
import { fakeRegistries, skillFiles } from "./skills-helpers.js";

const RUN = "/dashboard/library/run";
const JSON_ONLY = { accept: "application/json" };

async function setup(overrides = {}) {
  const w = await runsSetup(overrides);
  const { browser } = w.a;
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const response = await browser.request(path, { headers });
    return { response, html: await response.text() };
  };
  const csrf = hiddenField((await get("/dashboard")).html, "csrf");
  const post = async (fields: [string, string][], path = RUN) => {
    const response = await browser.post(path, [["csrf", csrf], ...fields]);
    return { response, html: await response.text(), to: response.headers.get("location") ?? "" };
  };
  return { ...w, get, post, csrf, media: (id: string) => `multix://media/${id}` };
}
const text = (html: string) => html.replaceAll("&#34;", '"').replaceAll("&#39;", "'");

describe("what can be made with a file", () => {
  it("leads from the file to commands that take its kind, ready ones first", async () => {
    const { add, get } = await setup();
    const id = add("hero.png");
    const detail = await get(`/dashboard/library?file=${id}`);
    expect(detail.html).toContain(`href="${RUN}?file=${id}"`);
    const { html, response } = await get(`${RUN}?file=${id}`);
    expect(response.status).toBe(200);
    expect(html).toContain("hero.png");
    expect(html).toContain(`use=gemini+image-to-image%3Aref&#38;file=${id}`);
    expect(html).not.toContain("elevenlabs+transcribe");
    // Commands that need another key are there, after the ones that can run.
    expect(html.indexOf("gemini image-to-image")).toBeLessThan(html.indexOf("once you add"));
    expect(html.indexOf("openai image-to-image")).toBeGreaterThan(html.indexOf("once you add"));
    expect((await get(`${RUN}?file=med_${"0".repeat(32)}`)).response.status).toBe(404);
  });

  it("speaks Vietnamese", async () => {
    const { add, get } = await setup();
    const { html } = await get(`${RUN}?file=${add("a.png")}&lang=vi`);
    expect(html).toContain("Bạn muốn tạo gì?");
  });
});

describe("the form of a command", () => {
  it("starts with the file in its field, by alias when it has one", async () => {
    const { add, get, project, edit } = await setup();
    const id = add("hero.png");
    await edit(id, { project_id: await project("Summer"), alias: "hero" });
    const { html } = await get(`${RUN}?use=gemini+image-to-image:ref&file=${id}`);
    expect(html).toContain(">@summer/hero</textarea>");
    expect(html).toContain("Now: hero.png");
    expect(html).toContain('data-kinds="image"');
    expect(html).toContain('name="o.prompt"');
    expect(html.indexOf('name="i.ref"')).toBeLessThan(html.indexOf('name="o.prompt"'));
    expect((await get(`${RUN}?use=no+such`)).response.status).toBe(400);
  });

  it("runs like the API: caps, link and history are the same", async () => {
    const { add, post, get, specs, s3, call, media } = await setup();
    const id = add("hero.png");
    const started = await post([
      ["use", "gemini image-to-image:ref"],
      ["i.ref", media(id)],
      ["o.prompt", "make it blue"],
      ["intent", "run"],
    ]);
    expect(started.response.status).toBe(303);
    expect(started.to).toMatch(new RegExp(`^${RUN}/[0-9a-f-]{36}$`));
    const [spec] = [...specs.values()];
    expect(spec?.argv).toContain("--prompt=make it blue");
    expect(await (await s3.fetch(spec?.inputs[0]?.url ?? "")).text()).toBe("hero.png");
    const state = await get(started.to);
    expect(state.html).toContain("Your run");
    const part = JSON.parse((await get(started.to, JSON_ONLY)).html);
    expect(part).toMatchObject({ over: expect.any(Boolean), html: expect.any(String) });
    const { body } = await call(`/library/assets/${id}`);
    expect(body.last_used_at).not.toBeNull();
  });

  it("shows the price without starting, and what was typed when a run is refused", async () => {
    const { add, post, specs, media } = await setup();
    const ref = media(add("hero.png"));
    const typed: [string, string][] = [
      ["use", "gemini image-to-image:ref"],
      ["i.ref", ref],
      ["o.prompt", 'a "blue" one'],
    ];
    const price = await post([...typed, ["intent", "price"]]);
    expect(price.html).toMatch(/Expected price|price is not known/);
    const dear = await post([...typed, ["max_cost_usd", "0"], ["intent", "run"]]);
    expect(dear.response.status).toBe(400);
    expect(text(dear.html)).toContain('a "blue" one');
    expect(dear.html).toContain(ref);
    const wrong = await post([
      ["use", "gemini image-to-image:ref"],
      ["i.ref", media(add("clip.mp4"))],
      ["o.prompt", "x"],
      ["intent", "run"],
    ]);
    expect(wrong.response.status).toBe(422);
    expect(wrong.html).toContain("This kind of file does not fit there.");
    expect(specs.size).toBe(0);
  });

  it("reads a reference only in file fields", async () => {
    const { add, post, specs, media } = await setup();
    const id = add("hero.png");
    await post([
      ["use", "gemini image-to-image:ref"],
      ["i.ref", media(id)],
      ["o.prompt", `like ${media(id)}`],
      ["intent", "run"],
    ]);
    expect([...specs.values()][0]?.argv).toContain(`--prompt=like ${media(id)}`);
  });

  it("needs the session and its token, and shows only the account's own runs", async () => {
    const { a, post, account, get } = await setup();
    const refused = await a.browser.post(RUN, [["intent", "run"]]);
    expect(refused.status).toBe(403);
    const { to } = await post([
      ["use", "gemini generate"],
      ["o.prompt", "a fox"],
      ["a.prompt", "a fox"],
      ["intent", "run"],
    ]);
    expect((await get(to)).response.status).toBe(200);
    const other = await account({ id: 2, login: "hubot" });
    expect((await other.browser.request(to)).status).toBe(404);
  });

  it("stops a run", async () => {
    const { post, get } = await setup();
    const { to } = await post([
      ["use", "gemini generate"],
      ["o.prompt", "a fox"],
      ["a.prompt", "a fox"],
      ["intent", "run"],
    ]);
    const stopped = await post([
      ["run_id", to.split("/").at(-1) as string],
      ["intent", "stop"],
    ]);
    expect(stopped.to).toBe(to);
    expect((await get(to)).response.status).toBe(200);
  });
});

describe("choosing files", () => {
  it("lists the account's files with what a field needs", async () => {
    const { add, get, project, edit } = await setup();
    const image = add("hero.png");
    add("song.mp3");
    await edit(image, { project_id: await project("Summer"), alias: "hero" });
    const all = async (query: string) =>
      JSON.parse((await get(`${RUN}?part=files${query}`, JSON_ONLY)).html) as { html: string };
    const images = await all("&kind=image");
    expect(images.html).toContain('data-ref="@summer/hero" data-kind="image" data-name="hero.png"');
    expect(images.html).not.toContain("song.mp3");
    expect((await all("&q=song")).html).toContain("song.mp3");
    expect((await all("&q=nothing")).html).toContain("No files match.");
  });

  it("stores a dropped file and answers with its reference", async () => {
    const { a, csrf } = await setup();
    const body = new FormData();
    body.set("csrf", csrf);
    body.set("file", new File(["png"], "new.png", { type: "image/png" }));
    const probe = new Request("https://mcp.example.com/", { method: "POST", body });
    const response = await a.browser.request("/dashboard/library/upload", {
      method: "POST",
      headers: {
        ...JSON_ONLY,
        origin: "https://mcp.example.com",
        "content-type": probe.headers.get("content-type") ?? "",
        "content-length": "400",
      },
      body: await probe.arrayBuffer(),
    });
    expect(await response.json()).toEqual({
      ref: expect.stringMatching(/^multix:\/\/media\/med_[0-9a-f]{32}$/),
      name: "new.png",
      kind: "image",
    });
  });
});

describe("aliases on the page", () => {
  it("sets, shows and clears one", async () => {
    const { add, project, edit, post, get } = await setup();
    const id = add("hero.png");
    const summer = await project("Summer");
    await edit(id, { project_id: summer });
    const save = (alias: string) =>
      post(
        [
          ["id", id],
          ["back", `file=${id}`],
          ["alias", alias],
        ],
        "/dashboard/library/edit",
      );
    await save("Hero Shot");
    expect((await get(`/dashboard/library?file=${id}`)).html).toContain(
      'value="@summer/hero-shot"',
    );
    await save("");
    expect((await get(`/dashboard/library?file=${id}`)).html).not.toContain("@summer/");
  });
});

describe("workflows", () => {
  const manifest = {
    version: 1,
    description: "Two looks",
    inputs: {
      photo: { type: "url", required: true, description: "The product" },
      count: { type: "integer", default: 2, min: 1, max: 4 },
    },
    steps: [
      {
        id: "blue",
        command: "gemini image-to-image",
        options: { prompt: "blue {{inputs.count}}" },
        inputs: { ref: "{{inputs.photo}}" },
      },
    ],
  };
  const URI = "skill://private/studio/SKILL.md";

  it("offers an allowed workflow for a file it takes and starts it", async () => {
    const registries = fakeRegistries();
    const { a, add, get, post, call, specs, media } = await setup({ MULTIX_SKILLS: registries });
    await registries.getByName(a.userId).publish({
      ownerId: a.userId,
      visibility: "private",
      files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(manifest) }),
    });
    const id = add("hero.png");
    const link = `workflow=${encodeURIComponent(URI)}`;
    expect((await get(`${RUN}?file=${id}`)).html).not.toContain(link);

    const key = await a.key(["account", "workflows", "workflows:authorize"]);
    const shown = await call(`/workflows?uri=${encodeURIComponent(URI)}`, {}, key);
    const { revision, digest } = shown.body;
    const allowed = await call(
      "/workflow-authorizations",
      send("POST", { uri: URI, revision, digest }),
      key,
    );
    expect(allowed.status).toBe(201);
    expect((await get(`${RUN}?file=${id}`)).html).toContain(link);
    expect((await get(`${RUN}?file=${add("a.mp3")}`)).html).not.toContain(link);

    const form = await get(`${RUN}?${link}&file=${id}`);
    expect(form.html).toContain(`value="${media(id)}"`);
    expect(form.html).toContain('data-kinds="image"');
    const started = await post([
      ["workflow", URI],
      ["w.photo", media(id)],
      ["w.count", "3"],
      ["intent", "run"],
    ]);
    expect(started.to).toMatch(new RegExp(`^${RUN}/workflow/`));
    expect([...specs.values()][0]?.argv).toContain("--prompt=blue 3");
    expect((await get(started.to)).html).toContain("gemini image-to-image");
  });

  it("shows the price of a graph first, then each step of its run", async () => {
    const registries = fakeRegistries();
    const { a, add, get, post, call, specs, media } = await setup({ MULTIX_SKILLS: registries });
    const steps = [
      { ...manifest.steps[0], matrix: ["look"], options: { prompt: "{{matrix.look}}" } },
      { ...manifest.steps[0], id: "copy", needs: ["blue"], options: { prompt: "again" } },
    ];
    const graph = { ...manifest, version: 2, matrix: { look: ["blue", "red"] }, steps };
    await registries.getByName(a.userId).publish({
      ownerId: a.userId,
      visibility: "private",
      files: skillFiles("studio", "Studio", { [WORKFLOW_FILE]: JSON.stringify(graph) }),
    });
    const key = await a.key(["workflows", "workflows:authorize"]);
    const { revision, digest } = (await call(`/workflows?uri=${encodeURIComponent(URI)}`, {}, key))
      .body;
    const allow = { uri: URI, revision, digest };
    const cheap = { ...allow, max_cost_usd: 0.01, cost_policy: "estimate" };
    await call("/workflow-authorizations", send("POST", cheap), key);
    const fields: [string, string][] = [
      ["workflow", URI],
      ["w.photo", media(add("hero.png"))],
    ];
    const over = text((await post([...fields, ["intent", "price"]])).html);
    expect(over).toMatch(/notice warn[^>]*>[^<]*0\.01/);
    await call("/workflow-authorizations", send("POST", allow), key);
    const priced = (await post([...fields, ["intent", "price"]])).html;
    expect(priced).toMatch(/Expected price: \$/);
    expect(priced).not.toContain('name="max_cost_usd"');
    expect(specs.size).toBe(0);

    const started = await post([...fields, ["intent", "run"]]);
    const { html } = await get(started.to);
    expect(html).toContain("blue.1");
    expect(html).toContain("gemini image-to-image, gemini, red");
  });
});
