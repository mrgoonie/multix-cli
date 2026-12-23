/** Selecting files on the library page, in a real browser. */

import { createServer } from "node:http";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { storageBindingOf } from "../src/library/storage-binding.js";
import { CHROME, type ChromePage, openInChrome } from "./chrome.js";
import { SETTINGS } from "./library-helpers.js";
import { librarySetup } from "./library-rest.js";

describe.skipIf(!CHROME)("selecting files with the mouse", () => {
  let page: ChromePage;
  let stop: () => void;

  beforeAll(async () => {
    const w = await librarySetup();
    await w.a.connect(SETTINGS);
    const bindingId = (await storageBindingOf(SETTINGS)).id;
    for (let i = 1; i <= 6; i++) {
      w.core(w.a.userId).index.record({
        bindingId,
        key: `multix/p/${i}.mp3`,
        name: `${i}.mp3`,
        mime: "audio/mpeg",
        bytes: 1,
        source: "uploaded",
        storedAt: i,
      });
    }
    // The signed-in browser of the test asks for the pages, so Chrome needs no session.
    const server = createServer(async (req, res) => {
      const answer = await w.a.browser.request(req.url ?? "/");
      res.writeHead(answer.status, {
        "content-type": answer.headers.get("content-type") ?? "text/plain",
      });
      res.end(Buffer.from(await answer.arrayBuffer()));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    stop = () => {
      server.close();
      server.closeAllConnections();
    };
    page = await openInChrome(`http://127.0.0.1:${port}/dashboard/library`);
    const ready = `document.readyState === "complete" && document.documentElement.classList.contains("js")`;
    // The first page of the tab goes away while it is asked.
    while (!(await page.eval<boolean>(ready).catch(() => false))) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
  }, 30_000);
  afterAll(async () => {
    await page?.close();
    stop?.();
  });

  const box = (n: number) => `.lib-item:nth-child(${n}) .lib-pick input`;
  const picked = () =>
    page.eval<number[]>(
      `[...document.querySelectorAll(".lib-pick input")].flatMap((box, i) => box.checked ? [i + 1] : [])`,
    );
  const counted = () =>
    page.eval<string>(`document.querySelector("[data-selected-count]").textContent`);
  const clear = () => page.eval(`document.querySelector("[data-clear]").click()`);

  it("ticks every file of a range, the clicked one included", async () => {
    await page.click(box(2));
    await page.click(box(5), { shift: true });
    expect(await picked()).toEqual([2, 3, 4, 5]);
    expect(await counted()).toContain("4");
    // A file that was ticked already stays ticked.
    await page.click(box(4), { shift: true });
    expect(await picked()).toEqual([2, 3, 4, 5]);
    await page.click(box(3));
    expect(await picked()).toEqual([2, 4, 5]);
    await clear();
  });

  it("does the same from the file's card, without opening it", async () => {
    await page.click(box(5));
    await page.click(".lib-item:nth-child(3) .lib-open", { shift: true });
    expect(await picked()).toEqual([3, 4, 5]);
    expect(await page.eval(`document.querySelector("[data-detail]").hidden`)).toBe(true);
    await clear();
    expect(await picked()).toEqual([]);
  });
});
