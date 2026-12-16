import assert from "node:assert/strict";
import test from "node:test";
import { caseStudySources, contentSecurityPolicy } from "../scripts/write-security-headers.mjs";

/** The markup case-studies.astro renders for one item. */
const player = (video, kind, poster) =>
  `<li class="mx-card mx-case"><a class="mx-case-media" href="${video}" data-video="${video}" data-video-kind="${kind}" data-video-title="Demo"><img src="${poster}" alt="" loading="lazy"><span class="mx-play">Play</span></a></li>`;

const directive = (csp, name) => new RegExp(`(?:^|; )${name} ([^;]*)`).exec(csp)?.[1];

test("case-study players add only their exact origins to the matching directives", () => {
  const html = [
    player(
      "https://www.youtube-nocookie.com/embed/abcdefghijk?autoplay=1&amp;rel=0",
      "embed",
      "https://i.ytimg.com/vi/abcdefghijk/hq.jpg",
    ),
    player("https://cdn.example.com/videos/demo.mp4", "file", "/posters/demo.webp"),
    player("/videos/local.mp4", "file", "data:image/webp;base64,AAAA"),
  ].join("");
  const sources = caseStudySources(html);
  assert.deepEqual([...sources.frame], ["https://www.youtube-nocookie.com"]);
  assert.deepEqual([...sources.media], ["https://cdn.example.com"]);
  assert.deepEqual([...sources.img], ["https://i.ytimg.com"]);

  const csp = contentSecurityPolicy(new Set(), sources);
  assert.equal(directive(csp, "frame-src"), "'self' https://www.youtube-nocookie.com");
  assert.equal(directive(csp, "media-src"), "'self' https://cdn.example.com");
  assert.equal(directive(csp, "img-src"), "'self' data: https://i.ytimg.com");
  assert.equal(directive(csp, "default-src"), "'self'");
  assert.equal(directive(csp, "frame-ancestors"), "'none'");
});

test("without case studies the CSP adds no frame-src, media-src or off-site origin", () => {
  const sources = caseStudySources("<main><a href='/docs'>Docs</a></main>");
  const csp = contentSecurityPolicy(new Set(), sources);
  assert.doesNotMatch(csp, /frame-src|media-src|https?:/);
  assert.equal(directive(csp, "img-src"), "'self' data:");
});

test("same-origin absolute URLs need no extra source", () => {
  const sources = caseStudySources(
    player("https://multix.zuey.me/v/a.mp4", "file", "https://multix.zuey.me/p.webp"),
  );
  assert.equal(sources.media.size + sources.img.size + sources.frame.size, 0);
});

test("a case-study video over plain http fails the build", () => {
  assert.throws(
    () => caseStudySources(player("http://cdn.example.com/a.mp4", "file", "/p.webp")),
    /https/,
  );
});

test("a case-study player the parser cannot read fails the build", () => {
  const renamed = player("https://cdn.example.com/a.mp4", "file", "/p.webp").replace(
    "data-video=",
    "data-src=",
  );
  assert.throws(() => caseStudySources(renamed), /found 1 case-study player\(s\) but parsed 0/);
  assert.doesNotThrow(() =>
    caseStudySources(player("https://cdn.example.com/a.mp4", "file", "/p.webp").repeat(2)),
  );
});
