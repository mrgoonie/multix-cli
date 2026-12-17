import { ValidationError } from "../../core/errors.js";
import { isNonPublicHost } from "../../core/url-safety.js";

/** Check the two exclusive modes before the hosted runner downloads any inputs. */
export function assertVideoGuidance(input: {
  firstFrame: boolean;
  lastFrame: boolean;
  references: boolean;
}): void {
  if (input.references && (input.firstFrame || input.lastFrame)) {
    throw new ValidationError("Use --ref-image without --image-url or --last-frame-url.");
  }
  if (input.lastFrame && !input.firstFrame) {
    throw new ValidationError("--last-frame-url requires --image-url.");
  }
  if (!input.references && !input.firstFrame) {
    throw new ValidationError("Provide --image-url or at least one --ref-image.");
  }
}

/** Commander actions run after the CLI's estimate-only exit. Validate both paths identically. */
export function assertVideoOptions(opts: {
  imageUrl?: string;
  lastFrameUrl?: string;
  refImage?: readonly string[];
}): void {
  assertVideoGuidance({
    firstFrame: opts.imageUrl !== undefined,
    lastFrame: opts.lastFrameUrl !== undefined,
    references: Boolean(opts.refImage?.length),
  });
  if (opts.imageUrl?.trim() === "" || opts.lastFrameUrl?.trim() === "") {
    throw new ValidationError("Frame URLs must not be empty.");
  }
  for (const value of opts.refImage ?? []) assertVideoReference(value);
}

/** Keep signed URLs intact and out of errors. Windows drive letters are local paths. */
function assertVideoReference(value: string): void {
  const invalid = () =>
    new ValidationError("--ref-image must be a local image path or a public HTTPS URL.");
  if (!value.trim() || value !== value.trim() || value.startsWith("//")) throw invalid();
  if (/^[a-z]:[\\/]/i.test(value) || !/^[a-z][a-z\d+.-]*:/i.test(value)) return;
  if (!/^https:\/\/[^/\\\s]/i.test(value) || /[\s\\]/.test(value)) {
    throw invalid();
  }
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw invalid();
  }
  if (url.username || url.password || isNonPublicHost(url.hostname)) throw invalid();
}
