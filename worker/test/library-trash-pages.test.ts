/** The trash and cleanup pages of the dashboard, as forms without script. */

import { describe, expect, it } from "vitest";
import { DAY } from "./library-helpers.js";
import { hiddenField } from "./oauth-harness.js";
import { trashSetup } from "./trash-setup.js";

const TRASH = "/dashboard/library/trash";
const CLEANUP = "/dashboard/library/cleanup";

async function setup(names?: string[]) {
  const w = await trashSetup(names);
  const { browser } = w.a;
  const text = async (path: string) => (await browser.request(path)).text();
  const csrf = hiddenField(await text(`/dashboard/library?file=${w.idOf("fox.png")}`), "csrf");
  const submit = async (path: string, fields: [string, string][]) => {
    const response = await browser.post(path, [["csrf", csrf], ...fields]);
    const to = response.headers.get("location");
    return { status: response.status, to, html: to ? "" : await response.text() };
  };
  const ids = (...files: string[]) => files.map((name): [string, string] => ["id", w.idOf(name)]);
  return { ...w, text, submit, ids };
}

describe("the trash on the dashboard", () => {
  it("takes a file from its details and several from the list, and restores them", async () => {
    const w = await setup();
    const details = await w.text(`/dashboard/library?file=${w.idOf("fox.png")}`);
    expect(details).toContain(`action="${TRASH}"`);
    expect(details).toContain(`formaction="${TRASH}"`);
    expect(details).toContain(`href="${TRASH}"`);
    const back: [string, string] = ["back", "kind=image"];
    const moved = await w.submit(TRASH, [
      ...w.ids("fox.png", "clip.mp4"),
      back,
      ["intent", "trash"],
    ]);
    expect(moved.to).toBe("/dashboard/library?kind=image&notice=library-trashed");
    const page = await w.text(TRASH);
    expect(page).toContain("2 files, 15 B");
    expect(page).toContain("Nothing is deleted by itself");
    expect(page).toMatch(/Kept until \d{4}-\d\d-\d\d/);

    expect((await w.submit(TRASH, [["intent", "restore"]])).html).toContain("Choose at least one");
    const one = await w.submit(TRASH, [...w.ids("clip.mp4"), ["restore", w.idOf("fox.png")]]);
    expect(one.to).toBe(`${TRASH}?notice=library-restored`);
    expect((await w.get("/assets")).assets).toMatchObject([{ id: w.idOf("fox.png") }]);
    const late = await w.submit(TRASH, [...w.ids("fox.png"), ["intent", "restore"]]);
    expect(late.html).toContain("1 file could not be restored");
  });

  it("shows what goes before it deletes, and asks to confirm", async () => {
    const w = await setup(["fox.png", "<b>clip.mp4"]);
    const { share } = (await w.post("/shares", { id: w.idOf("fox.png") })).body;
    await w.trash("fox.png", "<b>clip.mp4");
    const both = w.ids("fox.png", "<b>clip.mp4");
    const look = (extra: [string, string][] = []) =>
      w.submit(TRASH, [...both, ["intent", "purge-preview"], ...extra]);
    const blocked = (await look()).html;
    expect(blocked).toContain("A public link shows it");
    expect(blocked).toContain("Your rules keep it in the trash for longer");
    expect(blocked).not.toContain('name="plan"');
    expect(blocked).not.toContain('name="skip_wait"');
    expect(blocked).not.toContain("<b>clip");
    await w.send("DELETE", `/shares/${share.id}`);
    const waiting = (await look()).html;
    expect(waiting).toContain("Delete them now anyway");
    expect(waiting).not.toContain('name="plan"');

    const skip: [string, string] = ["skip_wait", "true"];
    const ready = (await look([skip])).html;
    expect(ready).toContain("2 files and 18 B are deleted from your bucket");
    const plan: [string, string] = ["plan", hiddenField(ready, "plan")];
    const purge = [...both, skip, plan, ["intent", "purge"]] as [string, string][];
    expect((await w.submit(TRASH, purge)).html).toContain("tick the box to confirm first");
    const confirm: [string, string] = ["confirm", "true"];
    const without = purge.filter(([name]) => name !== "plan");
    expect((await w.submit(TRASH, [...without, confirm])).status).toBe(409);
    expect(w.deletes()).toBe(0);

    await w.post("/trash/restore", { ids: [w.idOf("fox.png")] });
    const changed = await w.submit(TRASH, [...purge, confirm]);
    expect(changed.status).toBe(409);
    expect(changed.html).toContain("Something changed since this preview");
    expect(changed.html).toContain("It is not in the trash any more");
    expect(w.deletes()).toBe(0);

    await w.trash("fox.png");
    const again = hiddenField((await look([skip])).html, "plan");
    const done = await w.submit(TRASH, [...without, ["plan", again], confirm]);
    expect(done.to).toBe(`${TRASH}?notice=library-purged`);
    expect(w.objects()).toEqual([]);
    expect(await w.text(`${TRASH}?notice=library-purged`)).toContain("Deleted for good.");
  });

  it("says when the bucket stopped answering, and keeps the rest", async () => {
    const w = await setup();
    await w.trash("fox.png");
    const fields: [string, string][] = [...w.ids("fox.png"), ["skip_wait", "true"]];
    const { html } = await w.submit(TRASH, [...fields, ["intent", "purge-preview"]]);
    w.s3.failWith((method) =>
      method === "DELETE" ? new Response("", { status: 503 }) : undefined,
    );
    const half = await w.submit(TRASH, [
      ...fields,
      ["plan", hiddenField(html, "plan")],
      ["confirm", "true"],
      ["intent", "purge"],
    ]);
    expect(half.html).toContain("Still in the trash: 1 file");
    expect(half.html).toContain("Not deleted completely");
  });

  it("refuses forms without the session's token", async () => {
    const w = await setup();
    for (const path of [TRASH, CLEANUP]) {
      const forged = await w.a.browser.post(path, { csrf: "x", id: w.idOf("fox.png") });
      expect(forged.status).toBe(403);
    }
  });
});

describe("the cleanup page", () => {
  it("sets rules, looks for drafts and moves exactly those", async () => {
    const w = await setup();
    const project = (await w.post("/projects", { name: "Summer" })).body.id;
    expect(await w.text(CLEANUP)).toContain("No rule says after how many days");
    const rule = await w.submit(CLEANUP, [
      ["intent", "rule"],
      ["scope", "default"],
      ["trash_days", "10"],
      ["draft_days", "7"],
    ]);
    expect(rule.to).toBe(`${CLEANUP}?notice=library-policy-saved`);
    await w.submit(CLEANUP, [
      ["intent", "rule"],
      ["scope", project],
      ["trash_days", "20"],
      ["draft_days", ""],
    ]);
    expect((await w.get("/policies")).policies).toMatchObject([
      { trash_days: 10, draft_days: 7 },
      { project: "Summer", trash_days: 20, draft_days: null },
    ]);
    const wrong = await w.submit(CLEANUP, [
      ["intent", "rule"],
      ["scope", "default"],
      ["trash_days", "0"],
    ]);
    expect(wrong.status).toBe(409);
    expect(await w.text(CLEANUP)).toContain("Rules for Summer");

    w.clock.advance(8 * DAY);
    const look: [string, string][] = [
      ["intent", "preview"],
      ["project", ""],
    ];
    const seen = (await w.submit(CLEANUP, look)).html;
    expect(seen).toContain("Found 2 files, 15 B");
    expect((await w.get("/trash")).files).toEqual([]);
    await w.send("PATCH", `/assets/${w.idOf("fox.png")}`, { favorite: true });
    const run = (html: string) =>
      w.submit(CLEANUP, [
        ["intent", "run"],
        ["project", ""],
        ["plan", hiddenField(html, "plan")],
      ]);
    const changed = await run(seen);
    expect(changed.html).toContain("Something changed since this preview");
    expect(changed.html).toContain("Found 1 file, 8 B");
    expect((await run(changed.html)).to).toBe(`${TRASH}?notice=library-trashed`);
    expect((await w.get("/trash")).files).toMatchObject([{ asset: { name: "clip.mp4" } }]);
    await w.submit(CLEANUP, [
      ["intent", "reset"],
      ["scope", project],
    ]);
    expect((await w.get("/policies")).policies).toHaveLength(1);
  });

  it("offers copies to pick from, and finds files the bucket lost", async () => {
    const w = await setup();
    const { api } = w.core(w.a.userId);
    for (const id of [w.idOf("fox.png"), w.idOf("clip.mp4")]) {
      w.core(w.a.userId).index.sql.exec(
        "UPDATE asset_versions SET sha256 = ?, bytes = 7 WHERE asset_id = ?",
        "a".repeat(64),
        id,
      );
    }
    expect(api.duplicates(1).groups).toHaveLength(1);
    const page = await w.text(CLEANUP);
    expect(page).toContain("2 copies of 7 B. One would do and save 7 B.");
    expect(page).toContain("Never checked");
    const from: [string, string][] = [
      ["from", "cleanup"],
      ["intent", "trash"],
    ];
    expect((await w.submit(TRASH, from)).html).toContain("Choose at least one file first");
    const picked = await w.submit(TRASH, [...from, ...w.ids("clip.mp4")]);
    expect(picked.to).toBe(`${CLEANUP}?notice=library-trashed`);

    w.s3.objects.delete(w.pathOf("fox.png"));
    w.clock.advance(1_000);
    expect((await w.submit(CLEANUP, [["intent", "check"]])).to).toContain("library-checking");
    expect(await w.text(CLEANUP)).toContain("Checking now");
    await w.settle(w.a.userId);
    const lost = await w.text(CLEANUP);
    expect(lost).toContain("1 file missing");
    expect(lost).toContain("Last checked");
    expect(await w.text(`${CLEANUP}?lang=vi`)).toContain("Dọn dẹp");
  });
});
