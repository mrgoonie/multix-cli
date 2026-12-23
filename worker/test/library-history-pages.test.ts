/** How a file was made, on the dashboard: history, versions, comparing, making it again and reuse. */

import { describe, expect, it } from "vitest";
import { lineageSetup, sha } from "./lineage-setup.js";
import { hiddenField } from "./oauth-harness.js";

const LIB = "/dashboard/library";
const RUN = `${LIB}/run`;

async function setup(overrides = {}) {
  const w = await lineageSetup(overrides);
  const { browser } = w.a;
  const get = async (path: string) => {
    const response = await browser.request(path);
    return { response, html: await response.text() };
  };
  const csrf = hiddenField((await get("/dashboard")).html, "csrf");
  const send = async (path: string, fields: Record<string, string>) => {
    const response = await browser.post(path, [["csrf", csrf], ...Object.entries(fields)]);
    return { response, html: await response.text(), to: response.headers.get("location") ?? "" };
  };
  /** An image made from an uploaded one. */
  const made = async (options = {}) => {
    const source = w.add("source.png", { sha256: sha("a") });
    const request = {
      ...w.image,
      options: { ...w.image.options, ...options },
      inputs: { ref: `multix://media/${source}` },
    };
    const run = await w.start(request);
    const [file = ""] = await w.finish(run, ["fox.png"], { costUsd: 0.04, costEstimated: true });
    return { source, run, file, request };
  };
  return { ...w, get, send, made };
}
/** The fields of the run form as a browser would send them back. */
function filled(html: string): Record<string, string> {
  const decode = (value: string) =>
    value.replace(/&#(\d+);/g, (_all, code) => String.fromCharCode(Number(code)));
  const values: Record<string, string> = {};
  const form = html.slice(html.indexOf('<form method="post" action="/dashboard/library/run"'));
  for (const [tag, name = ""] of form.matchAll(/<input [^>]*?name="([^"]+)"[^>]*>/g)) {
    if (tag.includes('type="checkbox"') && !tag.includes(" checked")) continue;
    values[name] = decode(/ value="([^"]*)"/.exec(tag)?.[1] ?? "");
  }
  for (const [, name = "", value = ""] of form.matchAll(
    /<textarea [^>]*?name="([^"]+)"[^>]*>([^<]*)</g,
  )) {
    values[name] = decode(value);
  }
  for (const [, name = "", body = ""] of form.matchAll(
    /<select [^>]*?name="([^"]+)"[^>]*>(.*?)<\/select>/gs,
  )) {
    values[name] = decode(/<option value="([^"]*)" selected/.exec(body)?.[1] ?? "");
  }
  const { csrf: _csrf, ...rest } = values;
  return rest;
}

describe("the history of a file", () => {
  it("shows what was asked for, used, made and paid, and where a file went next", async () => {
    const { get, made } = await setup();
    const { source, file, run } = await made();
    expect((await get(`${LIB}?file=${file}`)).html).toContain(`href="${LIB}/${file}/history"`);
    const { html, response } = await get(`${LIB}/${file}/history`);
    expect(response.status).toBe(200);
    for (const shown of [
      "a red fox in the snow",
      "text, watermark",
      "bytedance/seedream-v4.5/edit",
      "<dt>seed</dt><dd>7</dd>",
      "about $0.04",
      run,
      `href="${LIB}/${source}/history?version=1"`,
      `again=${file}%401`,
    ]) {
      expect(html).toContain(shown);
    }
    const before = await get(`${LIB}/${source}/history`);
    expect(before.html).toContain("added by hand");
    expect(before.html).toContain(`href="${LIB}/${file}/history?version=1"`);
    expect(before.html).not.toContain("Make it again");
  });

  it("speaks Vietnamese", async () => {
    const { get, made } = await setup();
    const { file } = await made();
    const { html } = await get(`${LIB}/${file}/history?lang=vi`);
    expect(html).toContain("Các phiên bản");
    expect(html).toContain("Tạo lại");
  });

  it("knows only the account's own files", async () => {
    const { account, made } = await setup();
    const { file, source } = await made();
    const other = await account({ id: 2, login: "hubot" });
    const id = `multix://media/${file}`;
    for (const path of [
      `${LIB}/${file}/history`,
      `${LIB}/compare?${new URLSearchParams({ a: id, b: `multix://media/${source}` })}`,
      `${RUN}?again=${file}@1`,
    ]) {
      expect((await other.browser.request(path)).status).toBe(404);
    }
  });
});

describe("making a file again", () => {
  it("fills the form with the first run; the result is a new version and the first one stays", async () => {
    const { get, send, made, finish, specs, call } = await setup();
    const { file } = await made();
    const { html } = await get(`${RUN}?again=${file}@1`);
    const values = filled(html);
    expect(values).toMatchObject({
      again: `${file}@1`,
      "o.prompt": "a red fox in the snow",
      "o.seed": "7",
    });
    const changed = { ...values, "o.seed": "8" };
    const price = await send(RUN, { ...changed, intent: "price" });
    expect(price.response.status).toBe(200);
    expect(price.html).toMatch(/Expected price|price is not known/);
    expect(filled(price.html)["o.seed"]).toBe("8");
    expect(specs.size).toBe(1);

    const started = await send(RUN, { ...changed, intent: "run" });
    expect(started.response.status).toBe(303);
    const job = started.to.split("/").pop() ?? "";
    const { argv } = specs.get(job) ?? { argv: [] };
    expect(argv).toContain("--seed=8");
    expect(argv).toContain("--prompt=a red fox in the snow");
    expect(await finish(job, ["fox.png"])).toEqual([file]);

    const history = await get(`${LIB}/${file}/history`);
    expect(history.html).toContain("Version 2");
    const compare = /href="([^"]*\/compare\?[^"]*)"/.exec(history.html)?.[1] ?? "";
    const table = await get(compare.replaceAll("&#38;", "&"));
    expect(table.html).toMatch(/<th scope="row">seed<\/th><td[^>]*>7<\/td><td[^>]*>8<\/td>/);

    const back = await send(`${LIB}/version`, { id: file, version: "1" });
    expect(back.to).toContain(`${LIB}/${file}/history`);
    const { body } = await call(`/library/assets/${file}`);
    expect(body.version).toBe(1);
    expect((await get(`${LIB}/${file}/history`)).html).toContain("Version 2");
  });

  it("says what is missing and starts nothing until it is filled in", async () => {
    const { get, send, made, specs } = await setup();
    const { file } = await made({ prompt: "atlas-test-value-1" });
    const { html } = await get(`${RUN}?again=${file}@1`);
    expect(html).toContain("This value was not kept in full");
    expect(html).not.toContain("atlas-test-value-1");
    const values = filled(html);
    expect(values["o.prompt"]).toBe("");
    const refused = await send(RUN, { ...values, "o.seed": "9", intent: "run" });
    expect(refused.response.status).toBe(422);
    expect(refused.html).toContain("This value was not kept in full");
    expect(filled(refused.html)["o.seed"]).toBe("9");
    expect(specs.size).toBe(1);
    const started = await send(RUN, { ...values, "o.prompt": "a cat", intent: "run" });
    expect(started.response.status).toBe(303);
    expect(specs.size).toBe(2);
  });

  it("has nothing to repeat for a file that was added by hand", async () => {
    const { add, get } = await setup();
    const { response, html } = await get(`${RUN}?again=${add("mine.png")}@1`);
    expect(response.status).toBe(422);
    expect(html).toContain("nothing to repeat");
  });
});

describe("reuse", () => {
  it("is off unless asked for, then hands out the earlier result without a run", async () => {
    const { get, send, made, specs } = await setup();
    const { file } = await made();
    const form = await get(`${RUN}?again=${file}@1`);
    expect(form.html).toMatch(/<input type="checkbox" name="reuse" value="1" aria/);
    const values = filled(form.html);
    expect(values.reuse).toBeUndefined();
    const again = await send(RUN, { ...values, reuse: "1", intent: "run" });
    expect(again.response.status).toBe(200);
    expect(again.html).toContain("Nothing new was made or paid");
    expect(again.html).toContain("about $0.04");
    expect(again.html).toContain("fox.png");
    expect(specs.size).toBe(1);

    const plain = await send(RUN, { ...values, intent: "run" });
    expect(plain.response.status).toBe(303);
    expect(plain.to).not.toContain("notice=");
    expect(specs.size).toBe(2);

    // Nothing equal to hand out: it runs, and says so.
    const other = await send(RUN, { ...values, "o.seed": "8", reuse: "1", intent: "run" });
    expect((await get(other.to)).html).toContain("no equal earlier result");
    expect(specs.size).toBe(3);
  });

  it("is not offered for a command whose results are not kept apart", async () => {
    const { get } = await setup();
    expect((await get(`${RUN}?use=media+optimize`)).html).not.toContain('name="reuse"');
    expect((await get(`${RUN}?use=atlas+image-to-image`)).html).toContain('name="reuse"');
  });
});
