/**
 * The run pages beyond forms: choosing one of the account's files for a
 * field, dropping one from the panel, the library page or the computer, and
 * following a run without a reload. Fields are plain text, so everything can
 * also be typed.
 */

import { button } from "./shared/dom.js";

type Texts = Record<
  | "loadFailed"
  | "uploading"
  | "uploadFailed"
  | "tooLarge"
  | "added"
  | "signedOut"
  | "wrongKind"
  | "more"
  | "updateFailed"
  | "chosen",
  string
> & { maxBytes: number; kinds: Record<string, string> };

interface Chosen {
  ref: string;
  name: string;
  /** Not known for a file dragged from another page; the server checks it. */
  kind?: string;
}

class PageError extends Error {}

const DRAG_TYPE = "application/x-multix-file";
const PAGE = "/dashboard/library/run";
const form = document.querySelector<HTMLElement>("[data-run]");
const state = document.querySelector<HTMLElement>("[data-run-state]");
const status = document.querySelector<HTMLElement>("[data-status]");
document.documentElement.classList.add("js");

let clearing = 0;
function say(text: string): void {
  if (!status) return;
  status.textContent = text;
  clearTimeout(clearing);
  if (text) clearing = window.setTimeout(() => say(""), 8000);
}

const textsOf = (element: HTMLElement) => JSON.parse(element.dataset.text ?? "{}") as Texts;

async function ask<T>(url: string, texts: Texts, init: RequestInit = {}): Promise<T> {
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

if (form) choosing(form);
if (state && "waiting" in state.dataset) follow(state);

function choosing(root: HTMLElement): void {
  const texts = textsOf(root);
  const panel = root.querySelector<HTMLElement>("[data-files]");
  const fields = [...root.querySelectorAll<HTMLElement>(".run-file")];
  if (!panel || fields.length === 0) return;
  const list = panel.querySelector("[data-list]") as HTMLElement;
  const problem = panel.querySelector(".lib-error") as HTMLElement;
  const search = panel.querySelector("[data-search]") as HTMLInputElement;
  const kindSelect = panel.querySelector("[data-kind]") as HTMLSelectElement;
  let active = fields[0] as HTMLElement;

  const inputOf = (field: HTMLElement) =>
    field.querySelector("input,textarea") as HTMLInputElement | HTMLTextAreaElement;
  const kindsOf = (field: HTMLElement) => (field.dataset.kinds ?? "").split(" ");
  const errorOf = (field: HTMLElement) => field.querySelector(".lib-error") as HTMLElement;

  function put(field: HTMLElement, file: Chosen): void {
    if (file.kind && !kindsOf(field).includes(file.kind)) {
      errorOf(field).textContent = texts.wrongKind;
      return;
    }
    errorOf(field).textContent = "";
    const input = inputOf(field);
    const chosen = field.querySelector("[data-chosen]") as HTMLElement;
    const several = "multiple" in field.dataset && input.value.trim() !== "";
    input.value = several ? `${input.value.trimEnd()}\n${file.ref}` : file.ref;
    chosen.textContent =
      several && chosen.textContent
        ? `${chosen.textContent}, ${file.name}`
        : `${texts.chosen}: ${file.name}`;
    input.focus();
  }

  // ---- The panel of files

  let request = 0;
  async function load(next?: string): Promise<void> {
    const mine = ++request;
    const params = new URLSearchParams({ part: "files", q: search.value, kind: kindSelect.value });
    if (next) params.set("cursor", next);
    problem.replaceChildren();
    try {
      const page = await ask<{ html: string; next: string | null }>(`${PAGE}?${params}`, texts);
      if (mine !== request) return;
      list.querySelector("[data-more]")?.remove();
      if (next) list.insertAdjacentHTML("beforeend", page.html);
      else list.innerHTML = page.html;
      const { next: after } = page;
      if (after) list.append(button(texts.more, () => void load(after), { "data-more": "" }));
    } catch (error) {
      if (mine !== request) return;
      const again = reason(error, texts.loadFailed);
      problem.replaceChildren(button(again, () => void load(next)));
    }
  }

  function activate(field: HTMLElement): void {
    for (const other of fields) other.classList.toggle("active", other === field);
    const kinds = kindsOf(field);
    const same = kinds.join() === [...kindSelect.options].map(({ value }) => value).join();
    active = field;
    if (same) return;
    kindSelect.replaceChildren(...kinds.map((kind) => new Option(texts.kinds[kind], kind)));
    kindSelect.hidden = kinds.length < 2;
    void load();
  }

  let typing = 0;
  search.addEventListener("input", () => {
    clearTimeout(typing);
    typing = window.setTimeout(() => void load(), 250);
  });
  kindSelect.addEventListener("change", () => void load());
  const pickOf = (target: EventTarget | null) =>
    target instanceof Element ? target.closest<HTMLElement>(".run-pick") : null;
  const chosenOf = ({ dataset }: HTMLElement): Chosen => ({
    ref: dataset.ref ?? "",
    name: dataset.name ?? "",
    kind: dataset.kind,
  });
  list.addEventListener("click", (event) => {
    const pick = pickOf(event.target);
    if (pick) put(active, chosenOf(pick));
  });
  list.addEventListener("dragstart", (event) => {
    const pick = pickOf(event.target);
    if (!pick || !event.dataTransfer) return;
    event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(chosenOf(pick)));
    event.dataTransfer.setData("text/plain", pick.dataset.ref ?? "");
    event.dataTransfer.effectAllowed = "copy";
  });

  // ---- Dropping on a field

  /** A file of the panel, or one whose link was dragged from the library page. */
  function dropped(data: DataTransfer): Chosen | null {
    const own = data.getData(DRAG_TYPE);
    if (own) return JSON.parse(own) as Chosen;
    const text = data.getData("text/uri-list") || data.getData("text/plain");
    const id = /med_[0-9a-f]{32}/.exec(text)?.[0];
    if (id) return { ref: `multix://media/${id}`, name: `multix://media/${id}` };
    return /^(https:\/\/\S+|@\S+\/\S+)$/.test(text.trim())
      ? { ref: text.trim(), name: text.trim() }
      : null;
  }

  async function add(field: HTMLElement, file: File): Promise<void> {
    if (file.size > texts.maxBytes) {
      errorOf(field).textContent = texts.tooLarge;
      return;
    }
    const body = new FormData();
    body.set("csrf", (root.querySelector("[name=csrf]") as HTMLInputElement).value);
    body.set("file", file);
    say(texts.uploading);
    try {
      const added = await ask<Chosen>("/dashboard/library/upload", texts, { method: "POST", body });
      put(field, added);
      say(texts.added);
      void load();
    } catch (error) {
      say("");
      errorOf(field).textContent = reason(error, texts.uploadFailed);
    }
  }

  for (const field of fields) {
    field.addEventListener("focusin", () => activate(field));
    field.querySelector("[data-choose]")?.addEventListener("click", () => {
      activate(field);
      panel.scrollIntoView({ block: "nearest" });
      search.focus();
    });
    inputOf(field).addEventListener("input", () => {
      (field.querySelector("[data-chosen]") as HTMLElement).textContent = "";
      errorOf(field).textContent = "";
    });
    field.addEventListener("dragover", (event) => {
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      field.classList.add("over");
    });
    field.addEventListener("dragleave", (event) => {
      if (!field.contains(event.relatedTarget as Node | null)) field.classList.remove("over");
    });
    field.addEventListener("drop", (event) => {
      event.preventDefault();
      field.classList.remove("over");
      activate(field);
      const { dataTransfer: data } = event;
      const local = data?.files[0];
      if (local) {
        void add(field, local);
        return;
      }
      const file = data && dropped(data);
      if (file) put(field, file);
    });
  }
  activate(active);
}

// ---- A run under way

function follow(root: HTMLElement): void {
  const texts = textsOf(root);
  const FIRST_MS = 3000;
  const LONGEST_MS = 30_000;
  const check = async (wait: number) => {
    let next = FIRST_MS;
    try {
      const { html, over } = await ask<{ html: string; over: boolean }>(location.href, texts);
      // Replacing the same markup would take the focus from its buttons.
      if (root.innerHTML !== html && !root.contains(document.activeElement)) root.innerHTML = html;
      else if (over) root.innerHTML = html;
      if (over) return;
    } catch (error) {
      next = Math.min(wait * 2, LONGEST_MS);
      say(reason(error, texts.updateFailed));
    }
    window.setTimeout(() => void check(next), next);
  };
  window.setTimeout(() => void check(FIRST_MS), FIRST_MS);
}
