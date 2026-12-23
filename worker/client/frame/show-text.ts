/** Markdown, transcripts, JSON and other text. */

import { clock, el } from "../shared/dom.js";
import type { ShowMessage } from "../shared/types.js";
import { markdown } from "./markdown.js";
import { parseTranscript } from "./transcript.js";

const pretty = (text: string): string => {
  try {
    return JSON.stringify(JSON.parse(text), null, 2);
  } catch {
    return text;
  }
};

export function showText({ family, name, bytes, cut, texts }: ShowMessage, view: HTMLElement) {
  // Half a character at the place where the file was cut becomes a sign of its own; drop it.
  const text = new TextDecoder().decode(bytes).replace(cut ? /\uFFFD+$/ : /$^/, "");
  const note = cut ? el("p", { class: "note" }, texts.onlyBeginning) : null;
  const page = el("article", { class: `text ${family}`, tabindex: "0", "aria-label": name });
  const cues = family === "transcript" ? parseTranscript(text) : [];
  if (text.trim() === "") page.append(el("p", { class: "muted" }, texts.emptyFile));
  else if (family === "markdown") page.append(...markdown(text));
  else if (cues.length > 0) {
    page.append(
      el(
        "ol",
        { class: "cues" },
        ...cues.map((cue) =>
          el(
            "li",
            {},
            el("time", {}, clock(cue.start)),
            el("p", {}, cue.speaker ? el("strong", {}, `${cue.speaker}: `) : null, cue.text),
          ),
        ),
      ),
    );
  } else {
    page.append(el("pre", {}, /\.json$/i.test(name) && !cut ? pretty(text) : text));
  }
  view.replaceChildren(...[note, page].filter((node) => node !== null));
}
