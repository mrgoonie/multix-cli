/**
 * Markdown as elements. Only the elements written here are ever made and text
 * is set as text, so markup in a file is shown as it is written instead of
 * running. Pictures are named, not loaded: opening a file must not tell
 * another server about it. Links show their address for the same reason.
 */

import { type Token, type Tokens, lexer } from "marked";
import { el } from "../shared/dom.js";

const ENTITIES: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  "#39": "'",
  nbsp: "\u00a0",
};
const plain = (text: string) =>
  text.replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, name: string) => ENTITIES[name] ?? "");

const inside = (tokens: Token[] | undefined, fallback = ""): Node[] =>
  tokens ? tokens.flatMap(nodesOf) : [document.createTextNode(plain(fallback))];

function listItem(item: Tokens.ListItem): HTMLElement {
  const box = item.task
    ? el("input", { type: "checkbox", disabled: true, checked: Boolean(item.checked) })
    : null;
  return el("li", {}, box, ...inside(item.tokens.filter(({ type }) => type !== "checkbox")));
}

function table({ header, rows }: Tokens.Table): HTMLElement {
  const cells = (tag: "th" | "td", row: Tokens.TableCell[]) =>
    el("tr", {}, ...row.map((cell) => el(tag, {}, ...inside(cell.tokens))));
  return el(
    "div",
    { class: "wide", tabindex: "0", role: "group" },
    el(
      "table",
      {},
      el("thead", {}, cells("th", header)),
      el("tbody", {}, ...rows.map((row) => cells("td", row))),
    ),
  );
}

function nodesOf(token: Token): Node[] {
  const { type } = token;
  const { tokens } = token as { tokens?: Token[] };
  const text = (token as { text?: string }).text ?? "";
  switch (type) {
    case "space":
    case "def":
      return [];
    case "heading": {
      const depth = Math.min(6, Math.max(1, (token as Tokens.Heading).depth)) as 1;
      return [el(`h${depth}`, {}, ...inside(tokens, text))];
    }
    case "paragraph":
      return [el("p", {}, ...inside(tokens, text))];
    case "blockquote":
      return [el("blockquote", {}, ...inside(tokens, text))];
    case "strong":
    case "em":
    case "del":
      return [el(type, {}, ...inside(tokens, text))];
    case "code":
      return [el("pre", { tabindex: "0" }, el("code", {}, text))];
    case "codespan":
      return [el("code", {}, text)];
    case "br":
      return [el("br")];
    case "hr":
      return [el("hr")];
    case "list": {
      const { ordered, start, items } = token as Tokens.List;
      return [
        ordered
          ? el("ol", { start: start || 1 }, ...items.map(listItem))
          : el("ul", {}, ...items.map(listItem)),
      ];
    }
    case "table":
      return [table(token as Tokens.Table)];
    case "link": {
      const { href } = token as Tokens.Link;
      const shown = el("span", { class: "link" }, ...inside(tokens, text));
      const same = shown.textContent === href || `mailto:${shown.textContent}` === href;
      return same ? [shown] : [shown, el("span", { class: "muted" }, ` (${href})`)];
    }
    case "image":
      return [el("span", { class: "muted" }, `[${plain(text) || (token as Tokens.Image).href}]`)];
    case "html":
      return [document.createTextNode(token.raw)];
    case "text":
    case "escape":
      return tokens ? inside(tokens) : [document.createTextNode(plain(text))];
    default:
      return [document.createTextNode(token.raw)];
  }
}

export const markdown = (text: string): Node[] => lexer(text, { gfm: true }).flatMap(nodesOf);
