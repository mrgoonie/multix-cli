/** The parts of the viewer that need no browser: where, when and how much is shown. */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { markdown } from "../frame/markdown.js";
import { parseTranscript } from "../frame/transcript.js";
import { frameRate, frameTime } from "../viewer/frame-step.js";
import { clampView, fitScale, zoomAt } from "../viewer/picture-fit.js";
import { peaks } from "../viewer/waveform.js";

describe("zoom", () => {
  const picture = { width: 4000, height: 2000 };
  const stage = { width: 1000, height: 1000 };
  const whole = { zoom: 1, x: 0.5, y: 0.5 };

  it("fits a large picture and leaves a small one its size", () => {
    expect(fitScale(picture, stage)).toBe(0.25);
    expect(fitScale({ width: 10, height: 10 }, stage)).toBe(1);
  });

  it("keeps the point under the pointer in its place", () => {
    const at = (view: typeof whole, px: number) =>
      view.x + px / (picture.width * fitScale(picture, stage) * view.zoom);
    const near = zoomAt(whole, 4, 200, 0, picture, stage);
    expect(near.zoom).toBe(4);
    expect(at(near, 200)).toBeCloseTo(at(whole, 200));
  });

  it("never loses the picture or zooms without end", () => {
    expect(clampView({ zoom: 0.1, x: 9, y: 9 }, picture, stage)).toEqual(whole);
    // Four times wider than the stage, so its middle stays an eighth from the edge.
    expect(clampView({ zoom: 4, x: 9, y: -9 }, picture, stage)).toEqual({
      zoom: 4,
      x: 0.875,
      y: 0.25,
    });
    expect(clampView({ zoom: 1e9, x: 0.5, y: 0.5 }, picture, stage).zoom).toBe(32);
  });
});

describe("frames", () => {
  it("reads the frame rate from the times frames are shown at", () => {
    const times = (fps: number, frames: number[]) => frames.map((n) => n / fps);
    expect(frameRate(times(24, [0, 1, 2, 4, 5]))).toBe(24);
    expect(frameRate(times(29.97, [3, 4, 5]))).toBe(29.97);
    expect(frameRate(times(12.5, [0, 1, 2]))).toBeCloseTo(12.5);
    // WebM rounds to milliseconds.
    const rounded = times(24, [0, 1, 2, 3, 5, 6]).map((time) => Math.round(time * 1000) / 1000);
    expect(frameRate(rounded)).toBe(24);
    expect(frameRate([1])).toBeNull();
    expect(frameRate([])).toBeNull();
  });

  it("goes to the middle of the next frame and stays inside the video", () => {
    let time = 0;
    for (const n of [1, 2, 3]) {
      time = frameTime(time, 1, 24, 6);
      expect(Math.floor(time * 24)).toBe(n);
    }
    expect(Math.floor(frameTime(time, -1, 24, 6) * 24)).toBe(2);
    expect(Math.floor(frameTime(0, -1, 24, 6) * 24)).toBe(0);
    expect(frameTime(5.99, 1, 24, 6)).toBeLessThan(6);
    expect(frameTime(1, 1, null, Number.NaN)).toBeGreaterThan(1);
  });
});

describe("waveform", () => {
  it("draws the loudest value of each part, of any channel", () => {
    const left = Float32Array.from([0, 0.1, 0, 0]);
    const right = Float32Array.from([0, 0, -0.2, 0]);
    expect(peaks([left, right], 2)).toEqual([0.5, 1]);
    expect(peaks([left], 100)).toHaveLength(4);
    expect(peaks([new Float32Array(8)], 2)).toEqual([0, 0]);
    expect(peaks([], 2)).toEqual([]);
  });
});

describe("transcripts", () => {
  it("reads SRT", () => {
    const srt =
      "\uFEFF1\r\n00:00:01,500 --> 00:00:03,000\r\nXin <b>chào</b>\r\n\r\n2\r\n01:00:04,000 --> 01:00:05,000\r\nTwo\r\nlines\r\n";
    expect(parseTranscript(srt)).toEqual([
      { start: 1.5, speaker: null, text: "Xin chào" },
      { start: 3604, speaker: null, text: "Two\nlines" },
    ]);
  });

  it("reads WebVTT with speakers, notes and settings", () => {
    const vtt =
      "WEBVTT\n\nNOTE made by hand\n\nintro\n00:02.000 --> 00:04.000 align:start\n<v.loud Ana>Tom &amp; Jerry &lt;script&gt;</v>\n\n00:05.000 --> 00:06.000\n\n";
    expect(parseTranscript(vtt)).toEqual([
      { start: 2, speaker: "Ana", text: "Tom & Jerry <script>" },
    ]);
    expect(parseTranscript("just some words")).toEqual([]);
  });
});

describe("Markdown", () => {
  /** Records what is made; the real page is checked for the same tags by its content policy. */
  class FakeNode {
    children: (FakeNode | string)[] = [];
    attributes: Record<string, string> = {};
    constructor(readonly tag: string) {}
    setAttribute(name: string, value: string) {
      this.attributes[name] = value;
    }
    append(...nodes: (FakeNode | string)[]) {
      this.children.push(...nodes);
    }
    get textContent(): string {
      return this.children.map((c) => (typeof c === "string" ? c : c.textContent)).join("");
    }
    all(): FakeNode[] {
      return [this, ...this.children.flatMap((c) => (typeof c === "string" ? [] : c.all()))];
    }
  }
  const page = globalThis as unknown as { document?: unknown };
  const before = page.document;
  beforeAll(() => {
    page.document = {
      createElement: (tag: string) => new FakeNode(tag),
      createTextNode: (text: string) => {
        const node = new FakeNode("#text");
        node.append(text);
        return node;
      },
    };
  });
  afterAll(() => {
    page.document = before;
  });
  const show = (text: string) => {
    const root = new FakeNode("root");
    root.append(...(markdown(text) as unknown as FakeNode[]));
    return { text: root.textContent, tags: root.all().map((n) => n.tag), nodes: root.all() };
  };

  it("shows markup as it is written and makes no element that loads or runs anything", () => {
    const evil = [
      "<script>alert(1)</script>",
      '<img src=x onerror="alert(1)">',
      "[go](javascript:alert(1))",
      "![pixel](https://evil.example/p.png)",
      "a <iframe src=//evil.example></iframe> b",
    ].join("\n\n");
    const { text, tags, nodes } = show(evil);
    for (const tag of ["script", "img", "iframe", "a"]) expect(tags).not.toContain(tag);
    expect(text).toContain("<script>alert(1)</script>");
    expect(text).toContain("go (javascript:alert(1))");
    expect(text).toContain("[pixel]");
    const names = new Set(nodes.flatMap((n) => Object.keys(n.attributes)));
    expect([...names].filter((name) => !["class"].includes(name))).toEqual([]);
  });

  it("formats headings, lists, tables and code", () => {
    const { tags, text } = show(
      "# Plan & more\n\n- [x] one\n- two **bold**\n\n|A|B|\n|-|-|\n|1|2|\n\n```\n<b>\n```\n",
    );
    for (const tag of ["h1", "ul", "li", "input", "strong", "table", "th", "td", "pre"]) {
      expect(tags).toContain(tag);
    }
    expect(text).toContain("Plan & more");
    expect(text).toContain("<b>");
  });
});
