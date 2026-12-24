/**
 * What the media library page can do beyond links and forms: keyboard,
 * selection, details beside the list, more files and changes without a
 * reload. The server sends markup it already escaped; every failure leaves the page
 * usable and offers the same step again.
 */

import { startPreviews } from "./library/previews.js";

type Texts = Record<
  | "selected"
  | "loading"
  | "loaded"
  | "loadFailed"
  | "saving"
  | "saved"
  | "partly"
  | "saveFailed"
  | "signedOut"
  | "retryPreview",
  string
>;

interface ItemsPart {
  html: string;
  count: number;
  next: string | null;
}

interface EditAnswer {
  changed: number;
  failed: number;
  items: Record<string, string>;
  problems: Record<string, string>;
}

class PageError extends Error {}

const root = document.querySelector<HTMLElement>("[data-library]");
if (root) start(root);

function start(root: HTMLElement): void {
  document.documentElement.classList.add("js");
  const find = <T extends HTMLElement>(selector: string) => root.querySelector<T>(selector);
  const texts = JSON.parse(root.dataset.text ?? "{}") as Texts;
  const list = find("[data-items]") as HTMLElement;
  const pane = find("[data-detail]") as HTMLElement;
  const status = document.querySelector("[data-status]") as HTMLElement;
  const bulk = find<HTMLFormElement>("#lib-edit");
  const narrow = matchMedia("(max-width:1250px)");

  let clearing = 0;
  /** A short message over the page; it leaves by itself, while errors of a file stay on the file. */
  const say = (text: string) => {
    status.textContent = text;
    clearTimeout(clearing);
    if (text) clearing = window.setTimeout(() => say(""), 8000);
  };
  const fill = (text: string, n: number, m = 0) =>
    text.replace("{n}", String(n)).replace("{m}", String(m));

  /** JSON of this page's own routes; a PageError has a message to show. */
  async function ask<T>(url: string, init: RequestInit = {}): Promise<T> {
    const response = await fetch(url, { ...init, headers: { accept: "application/json" } });
    if (!response.headers.get("content-type")?.startsWith("application/json")) {
      throw new PageError(response.redirected ? texts.signedOut : "");
    }
    const answer = await response.json();
    if (!response.ok) throw new PageError(typeof answer.error === "string" ? answer.error : "");
    return answer as T;
  }
  const reason = (error: unknown, fallback: string) =>
    (error instanceof PageError && error.message) || fallback;
  const previews = startPreviews(root, () => say(texts.loadFailed));

  // ---- Items, focus and selection

  const items = () => [...list.querySelectorAll<HTMLElement>(".lib-item")];
  const linkOf = (item: HTMLElement) => item.querySelector<HTMLAnchorElement>(".lib-open");
  const boxOf = (item: HTMLElement) => item.querySelector<HTMLInputElement>(".lib-pick input");
  const itemOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(".lib-item") : null;
  const selected = () => items().filter((item) => boxOf(item)?.checked);
  /** The item a Shift selection starts from. */
  let anchor: HTMLElement | null = null;

  /** One item is in the tab order; the arrow keys move between them. */
  function setCurrent(item: HTMLElement | undefined, focus = false): void {
    for (const other of items()) {
      const link = linkOf(other);
      const box = boxOf(other);
      if (link) link.tabIndex = other === item ? 0 : -1;
      if (box) box.tabIndex = -1;
    }
    if (item && focus) linkOf(item)?.focus();
  }

  function showSelection(): void {
    const picked = selected();
    const n = picked.length;
    previews.selected(picked);
    bulk?.classList.toggle("on", n > 0);
    const label = bulk?.querySelector("[data-selected-count]");
    if (label) label.textContent = fill(texts.selected, n);
  }

  function pick(item: HTMLElement, on: boolean): void {
    const box = boxOf(item);
    if (box) box.checked = on;
  }

  function pickRange(to: HTMLElement): void {
    const all = items();
    const from = all.indexOf(anchor ?? to);
    const end = all.indexOf(to);
    for (const item of all.slice(Math.min(from, end), Math.max(from, end) + 1)) pick(item, true);
    showSelection();
  }

  function clearSelection(): void {
    for (const item of items()) pick(item, false);
    showSelection();
  }

  function selectAll(): void {
    for (const item of items()) pick(item, true);
    showSelection();
  }

  list.addEventListener("click", (event) => {
    const item = itemOf(event.target);
    if (!item) return;
    const picking = event.target instanceof Element && event.target.closest(".lib-pick");
    if (event.shiftKey && (picking || event.target instanceof HTMLElement)) {
      // A checkbox whose click is prevented goes back to its old state after this handler.
      if (!(event.target instanceof HTMLInputElement)) event.preventDefault();
      pickRange(item);
      return;
    }
    if (picking) {
      anchor = item;
      return;
    }
    const link = event.target instanceof Element && event.target.closest(".lib-open");
    if (!link || event.metaKey || event.ctrlKey || event.button !== 0) return;
    event.preventDefault();
    setCurrent(item);
    anchor = item;
    void openDetail(item);
  });
  list.addEventListener("change", showSelection);
  root.addEventListener("click", (event) => {
    if (!(event.target instanceof Element)) return;
    if (event.target.closest("[data-select-all]")) selectAll();
    else if (event.target.closest("[data-clear]")) clearSelection();
    else if (event.target.closest("[data-close]")) {
      event.preventDefault();
      closeDetail();
    }
  });

  /** The nearest item in the next or previous row. */
  function vertical(from: HTMLElement, down: boolean): HTMLElement | undefined {
    const box = from.getBoundingClientRect();
    const middle = box.left + box.width / 2;
    let best: { item: HTMLElement; distance: number } | undefined;
    for (const item of items()) {
      const other = item.getBoundingClientRect();
      const gap = down ? other.top - box.bottom : box.top - other.bottom;
      if (gap < -2) continue;
      const distance = gap * 4 + Math.abs(other.left + other.width / 2 - middle);
      if (!best || distance < best.distance) best = { item, distance };
    }
    return best?.item;
  }

  list.addEventListener("keydown", (event) => {
    const item = itemOf(event.target);
    if (!item || event.altKey || event.target instanceof HTMLButtonElement) return;
    const { key } = event;
    if ((event.ctrlKey || event.metaKey) && key.toLowerCase() === "a") {
      event.preventDefault();
      selectAll();
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    const all = items();
    const at = all.indexOf(item);
    const moves: Record<string, () => HTMLElement | undefined> = {
      ArrowRight: () => all[at + 1],
      ArrowLeft: () => all[at - 1],
      ArrowDown: () => vertical(item, true),
      ArrowUp: () => vertical(item, false),
      Home: () => all[0],
      End: () => all.at(-1),
    };
    const move = moves[key];
    if (move) {
      event.preventDefault();
      const next = move();
      if (!next) return;
      if (event.shiftKey) {
        anchor ??= item;
        setCurrent(next, true);
        pickRange(next);
      } else {
        anchor = next;
        setCurrent(next, true);
      }
    } else if (key === " ") {
      event.preventDefault();
      pick(item, !boxOf(item)?.checked);
      anchor = item;
      showSelection();
    } else if (/^[0-5]$/.test(key)) {
      void quickEdit(item, `rating:${key}`);
    } else if (key === "v" || key === "V") {
      previews.view(item);
    } else if (key === "f" || key === "F") {
      void quickEdit(item, `favorite:${!item.querySelector(".lib-fav")}`);
    }
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if (document.querySelector("#lib-tree:popover-open,dialog[open]")) return;
    if (!pane.hidden) closeDetail();
    else if (selected().length > 0) clearSelection();
  });

  // ---- Details

  /** Where focus returns to when the details close. */
  let opener: HTMLElement | null = null;
  let detailRequest = 0;

  /** On a narrow screen the details cover the page, so the rest is out of reach. */
  function setModal(): void {
    const modal = !pane.hidden && narrow.matches;
    for (const element of document.querySelectorAll<HTMLElement>(
      ".sidebar,.usage-head,.lib-side,.lib-main,.lib~.card",
    )) {
      element.inert = modal;
    }
    if (modal) pane.setAttribute("role", "dialog");
    else pane.removeAttribute("role");
  }

  function markOpen(id: string | undefined): void {
    for (const item of items()) {
      if (item.dataset.id === id) linkOf(item)?.setAttribute("aria-current", "true");
      else linkOf(item)?.removeAttribute("aria-current");
    }
    const url = new URL(location.href);
    if (id) url.searchParams.set("file", id);
    else url.searchParams.delete("file");
    url.searchParams.delete("notice");
    history.replaceState(null, "", url);
  }

  async function openDetail(item: HTMLElement): Promise<void> {
    const link = linkOf(item);
    const id = item.dataset.id;
    if (!link || !id) return;
    const request = ++detailRequest;
    const url = new URL(location.href);
    url.searchParams.set("file", id);
    url.searchParams.set("part", "file");
    say(texts.loading);
    try {
      const { html } = await ask<{ html: string }>(url.href);
      if (request !== detailRequest) return;
      pane.innerHTML = html;
      pane.hidden = false;
      pane.scrollTop = 0;
      root.classList.add("has-detail");
      opener = item;
      markOpen(id);
      setModal();
      say("");
      pack();
      find("#lib-detail-title")?.focus();
    } catch (error) {
      if (request === detailRequest) say(reason(error, texts.loadFailed));
    }
  }

  function closeDetail(): void {
    const id = new URL(location.href).searchParams.get("file");
    pane.hidden = true;
    pane.replaceChildren();
    root.classList.remove("has-detail");
    markOpen(undefined);
    setModal();
    pack();
    const back =
      items().find((item) => item.dataset.id === (opener?.dataset.id ?? id)) ?? items()[0];
    setCurrent(back, true);
  }

  // ---- Changes

  let saving = false;

  /** Swap changed files in; the ones that failed keep their selection and say why. */
  function showEdit(answer: EditAnswer): void {
    const focused = itemOf(document.activeElement)?.dataset.id;
    for (const item of items()) {
      const id = item.dataset.id ?? "";
      const html = answer.items[id];
      const problem = answer.problems[id];
      if (html) {
        const holder = document.createElement("ul");
        holder.innerHTML = html;
        const fresh = holder.firstElementChild as HTMLElement;
        item.replaceWith(fresh);
        if (id === focused) setCurrent(fresh, true);
      } else if (problem) {
        pick(item, true);
        const error = item.querySelector(".lib-error");
        if (error) error.textContent = problem;
      }
    }
    if (!focused) setCurrent(items()[0]);
    showSelection();
    pack();
    const failed = Object.keys(answer.problems)[0];
    items()
      .find((item) => item.dataset.id === failed)
      ?.scrollIntoView({ block: "center" });
    say(
      answer.failed
        ? fill(texts.partly, answer.changed, answer.failed)
        : fill(texts.saved, answer.changed),
    );
  }

  /** Names of the fields somebody changed since the form was shown. */
  function touched(form: HTMLFormElement): string[] {
    return [...form.elements].flatMap((field) => {
      if (field instanceof HTMLSelectElement) {
        const before = [...field.options].findIndex((option) => option.defaultSelected);
        return field.selectedIndex === Math.max(before, 0) ? [] : [field.name];
      }
      if (!(field instanceof HTMLInputElement) || field.type === "hidden") return [];
      const same =
        field.type === "checkbox"
          ? field.checked === field.defaultChecked
          : field.value === field.defaultValue;
      return same ? [] : [field.name];
    });
  }

  /** Whether files may have left the list, or the numbers beside folders and the like are now wrong. */
  function isStale(changed: string[]): boolean {
    const uses: Record<string, string[]> = {
      min_rating: ["rating"],
      tags: ["tags", "add_tags", "remove_tags"],
      q: ["name", "tags", "add_tags", "remove_tags"],
    };
    const filters = [...new URL(location.href).searchParams.keys()];
    return (
      root.hasAttribute("data-smart") ||
      ["folder_id", "project_id", "add_to_collections", "remove_from_collections"].some((field) =>
        changed.includes(field),
      ) ||
      filters.some((name) => (uses[name] ?? [name]).some((field) => changed.includes(field)))
    );
  }

  async function send(form: FormData, changed: string[]): Promise<EditAnswer | undefined> {
    if (saving) return undefined;
    saving = true;
    root.setAttribute("aria-busy", "true");
    say(texts.saving);
    try {
      const answer = await ask<EditAnswer>("/dashboard/library/edit", {
        method: "POST",
        body: form,
      });
      showEdit(answer);
      if (answer.failed === 0 && isStale(changed)) location.reload();
      return answer;
    } catch (error) {
      say(reason(error, texts.saveFailed));
      return undefined;
    } finally {
      saving = false;
      root.removeAttribute("aria-busy");
    }
  }

  async function quickEdit(item: HTMLElement, change: string): Promise<void> {
    if (!bulk) return;
    const form = new FormData();
    for (const name of ["csrf", "back"]) form.set(name, new FormData(bulk).get(name) ?? "");
    form.set("id", item.dataset.id ?? "");
    form.set("quick", change);
    await send(form, [change.split(":")[0] as string]);
  }

  root.addEventListener("submit", async (event) => {
    const element = event.target;
    if (!(element instanceof HTMLFormElement) || !element.matches("[data-edit]")) return;
    // A button that goes to another page.
    if (event.submitter?.hasAttribute("formaction")) return;
    event.preventDefault();
    const form = new FormData(element, event.submitter);
    const quick = String(form.get("quick") ?? "").split(":")[0];
    const answer = await send(form, quick ? [quick] : touched(element));
    if (!answer) {
      if (pane.contains(element)) showPaneProblem(status.textContent ?? "");
      return;
    }
    if (pane.contains(element)) {
      const id = String(new FormData(element).get("id"));
      const problem = answer.problems[id];
      if (problem) showPaneProblem(problem);
      else {
        const saved = status.textContent;
        const item = items().find((other) => other.dataset.id === id);
        if (item) await openDetail(item);
        say(saved ?? "");
      }
    } else if (answer.failed === 0) {
      element.reset();
    }
  });

  function showPaneProblem(problem: string): void {
    const place = pane.querySelector(".lib-error");
    if (place) place.textContent = problem;
  }

  // ---- More files

  root.addEventListener("click", async (event) => {
    const more = event.target instanceof Element && event.target.closest("[data-more]");
    if (!(more instanceof HTMLAnchorElement)) return;
    event.preventDefault();
    if (more.ariaBusy === "true") return;
    more.ariaBusy = "true";
    say(texts.loading);
    const url = new URL(more.href);
    url.searchParams.set("part", "items");
    try {
      const part = await ask<ItemsPart>(url.href);
      const first = append(part.html);
      say(fill(texts.loaded, part.count));
      if (part.next) more.href = part.next;
      else more.remove();
      setCurrent(first, true);
      pack();
    } catch (error) {
      say(reason(error, texts.loadFailed));
    } finally {
      more.ariaBusy = "false";
    }
  });

  /** Add groups after the last one; a day that continues goes on in the same group. */
  function append(html: string): HTMLElement | undefined {
    const holder = document.createElement("div");
    holder.innerHTML = html;
    const first = holder.querySelector<HTMLElement>(".lib-item") ?? undefined;
    for (const group of [...holder.children] as HTMLElement[]) {
      const last = list.lastElementChild as HTMLElement | null;
      const target = last?.querySelector(".lib-items");
      if (last && target && last.dataset.day === group.dataset.day) {
        target.append(...group.querySelectorAll(".lib-item"));
      } else {
        list.append(group);
      }
    }
    return first;
  }

  // ---- Previews

  // Loading errors do not bubble, so listen on the way down.
  root.addEventListener(
    "error",
    (event) => {
      const image = event.target;
      if (!(image instanceof HTMLImageElement)) return;
      const box = image.closest<HTMLElement>(".lib-card,.lib-large");
      image.hidden = true;
      if (!box || box.querySelector(".lib-retry")) return;
      const retry = document.createElement("button");
      retry.type = "button";
      retry.className = "btn secondary small lib-retry";
      retry.textContent = texts.retryPreview;
      retry.addEventListener("click", () => {
        retry.remove();
        image.hidden = false;
        const url = new URL(image.src);
        url.searchParams.set("retry", String(Date.now()));
        image.src = url.href;
      });
      box.append(retry);
      pack();
    },
    true,
  );
  root.addEventListener("load", pack, true);

  // ---- Masonry: each item takes as many 4 px rows as it is tall, so reading order stays left to right.

  function pack(): void {
    if (root.dataset.view !== "masonry") return;
    for (const grid of list.querySelectorAll<HTMLElement>(".lib-items")) {
      grid.classList.add("packed");
      const heights = [...grid.children].map(
        (item) => (item.firstElementChild as HTMLElement).offsetHeight,
      );
      heights.forEach((height, i) => {
        (grid.children[i] as HTMLElement).style.gridRowEnd = `span ${Math.ceil((height + 12) / 4)}`;
      });
    }
  }
  new ResizeObserver(pack).observe(list);

  narrow.addEventListener("change", setModal);
  setCurrent(items().find((item) => linkOf(item)?.ariaCurrent === "true") ?? items()[0]);
  showSelection();
  setModal();
  pack();
  // Pictures that failed before this script ran sent their error already.
  for (const image of root.querySelectorAll("img")) {
    if (image.complete && image.naturalWidth === 0 && image.currentSrc) {
      image.dispatchEvent(new Event("error"));
    }
  }
}
