/**
 * Which kinds of file each media input of a command takes, by the name of its
 * option or positional. The server checks references against it before a run,
 * the dashboard offers matching commands from it, and the CLI resolves
 * references only in the inputs listed here.
 */

export const MEDIA_KINDS = ["image", "video", "audio", "model", "document", "other"] as const;
export type MediaKind = (typeof MEDIA_KINDS)[number];

type Kinds = readonly MediaKind[];
const IMAGE: Kinds = ["image"];
const VIDEO: Kinds = ["video"];
const AUDIO: Kinds = ["audio"];
const TIMED: Kinds = ["audio", "video"];
const VISUAL_OR_AUDIO: Kinds = ["image", "video", "audio"];
const READABLE: Kinds = ["image", "video", "audio", "document"];
/** Text and JSON; a type nobody recognised may still be text. */
const TEXT: Kinds = ["document", "other"];

const BY_NAME = new Map<string, Kinds>([
  ...[
    "ref",
    "image",
    "image-url",
    "imagePath",
    "input-image",
    "ref-image",
    "reference",
    "reference-image",
    "reference-images",
    "first-frame",
    "last-frame",
    "last-frame-url",
    "end-image",
    "background-image",
    "logo",
    "mask",
    "product-image",
    "product-mask",
    "template-image",
    "template-mask",
  ].map((name) => [name, IMAGE] as const),
  ...["video", "ref-video", "reference-video", "previous-video"].map(
    (name) => [name, VIDEO] as const,
  ),
  ...["audio", "ref-audio", "reference-audio", "sample", "known-speaker-reference", "music"].map(
    (name) => [name, AUDIO] as const,
  ),
  ...[
    "text-file",
    "turns-file",
    "lyrics-file",
    "transcript-file",
    "dictionary-file",
    "rules-file",
    "profile-file",
  ].map((name) => [name, TEXT] as const),
]);

/** Inputs whose name does not say what they take, by command. */
const BY_COMMAND: Readonly<Record<string, Readonly<Record<string, Kinds>>>> = {
  "gemini analyze": { files: READABLE },
  "prompt extract": { source: VISUAL_OR_AUDIO },
  "prompt verify": { recipe: TEXT, reference: IMAGE },
  "gemini decide": { files: READABLE },
  "video judge": { video: VIDEO, reference: IMAGE, storyboard: ["image", "document"] },
  "video defects": { video: VIDEO, reference: IMAGE, storyboard: ["image", "document"] },
  "gemini extract": { files: READABLE },
  "gemini transcribe": { files: TIMED },
  "openai transcribe": { input: TIMED },
  "openrouter transcribe": { input: AUDIO },
  "meta transcribe": { input: TIMED },
  "elevenlabs clone": { files: AUDIO },
  "elevenlabs voice-changer": { input: AUDIO },
  "elevenlabs transcribe": { input: TIMED },
  "elevenlabs music": { plan: TEXT },
  "elevenlabs dub": { input: TIMED, "source-url": TIMED },
  "elevenlabs isolate": { input: TIMED },
  "elevenlabs align": { input: AUDIO },
  "heygen video-agent": { file: READABLE },
  "heygen translate": { source: VIDEO },
  "topview materials-to-video": { file: ["image", "video"] },
  "fal run": { file: MEDIA_KINDS },
  "fal upload": { file: MEDIA_KINDS },
  "wavespeed run": { file: MEDIA_KINDS },
  "wavespeed upload": { file: MEDIA_KINDS },
  "atlas upload": { file: MEDIA_KINDS },
  "replicate run": { file: MEDIA_KINDS },
  "toapis upload": { file: VISUAL_OR_AUDIO },
  "topview upload": { file: VISUAL_OR_AUDIO },
  "media inspect": { file: VISUAL_OR_AUDIO },
  "media verify": { file: VISUAL_OR_AUDIO },
  "media frames": { file: VIDEO },
  "media check-receipt": { receipt: TEXT, file: VISUAL_OR_AUDIO },
  "media optimize": { input: VISUAL_OR_AUDIO },
  "media split": { input: VIDEO },
  "media batch": { "input-dir": VISUAL_OR_AUDIO },
  "doc convert": { input: ["document", "image", "other"] },
};

/**
 * Media inputs that go to the provider as an address it fetches itself, so a
 * local file does not do: `--image-url` and alike, and the ones listed here.
 */
export const takesMediaLink = (command: string, input: string): boolean =>
  input.endsWith("-url") ||
  command === "sume estimate" ||
  (command === "minimax generate-video" && input === "first-frame");

/** The kinds of file an input takes; undefined when it takes no media file. */
export function mediaKindsOf(command: string, input: string): Kinds | undefined {
  return BY_COMMAND[command]?.[input] ?? BY_NAME.get(input);
}
