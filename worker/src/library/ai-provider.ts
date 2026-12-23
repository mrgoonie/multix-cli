/**
 * One request to the provider the owner chose, and what became of it. It is
 * sent once: whether to send again is decided by the queue, because a request
 * without an answer may have been charged.
 */

import { type TokenUnits, tokenCost } from "../../../src/budget/text-model-prices.js";
import { HttpError, MultixError, ResponseTooLargeError } from "../../../src/core/errors.js";
import type { FetchLike } from "../../../src/core/fetch-json.js";
import {
  embedContent,
  extractText,
  generateContent,
} from "../../../src/providers/gemini/client.js";
import {
  createEmbedding,
  createJsonResponse,
  responseText,
} from "../../../src/providers/openai/text-client.js";
import { ANSWER_SCHEMA, MAX_OUTPUT_TOKENS } from "./ai-request.js";
import type { AiProvider } from "./ai-types.js";

const TIMEOUT_MS = 60_000;
const MAX_ANSWER_BYTES = 1024 * 1024;

export interface AiCall {
  provider: AiProvider;
  model: string;
  text: string;
  image: { mime: string; base64: string } | null;
  apiKey: string;
  fetch?: FetchLike;
}

/** Tokens the provider counted; undefined where it did not say. */
export interface AiUsage {
  input?: number;
  output?: number;
}

export type AiOutcome<T> =
  | { ok: true; value: T; usage: AiUsage; costUsd: number | null; ms: number }
  | {
      ok: false;
      /**
       * `refused`: it did no work and charges nothing. `rate_limited` the same,
       * for now. `key_refused`: no request will succeed with this key.
       * `uncertain`: it may have done the work.
       */
      why: "refused" | "rate_limited" | "key_refused" | "uncertain";
      status: number;
      retryAfterMs?: number;
      ms: number;
    };

/** Run one request; an error becomes the outcome it means for the bill. */
export async function outcomeOf<T>(
  send: () => Promise<{ value: T; usage: AiUsage; costUsd: number | null }>,
): Promise<AiOutcome<T>> {
  const started = Date.now();
  try {
    const answer = await send();
    return { ok: true, ...answer, ms: Date.now() - started };
  } catch (error) {
    const ms = Date.now() - started;
    if (error instanceof ResponseTooLargeError) {
      return { ok: false, why: "uncertain", status: 200, ms };
    }
    if (!(error instanceof HttpError)) {
      // A key that is not a header value and the like: nothing was sent.
      if (error instanceof MultixError) return { ok: false, why: "refused", status: 0, ms };
      return { ok: false, why: "uncertain", status: 0, ms };
    }
    const { status, retryAfterMs } = error;
    const why =
      status === 429
        ? "rate_limited"
        : status === 401 || status === 403
          ? "key_refused"
          : status >= 400 && status < 500 && status !== 408
            ? "refused"
            : "uncertain";
    return { ok: false, why, status, ...(retryAfterMs ? { retryAfterMs } : {}), ms };
  }
}

/** Gemini counts the tokens of a picture by themselves. */
function geminiUnits(
  usage: Awaited<ReturnType<typeof generateContent>>["usageMetadata"],
): TokenUnits | null {
  const {
    promptTokenCount: input,
    candidatesTokenCount: answer,
    thoughtsTokenCount: thoughts,
  } = usage ?? {};
  if (input === undefined || (answer === undefined && thoughts === undefined)) return null;
  const image =
    usage?.promptTokensDetails?.find(({ modality }) => modality === "IMAGE")?.tokenCount ?? 0;
  return {
    input_text_tokens: Math.max(0, input - image),
    input_image_tokens: image,
    output_text_tokens: (answer ?? 0) + (thoughts ?? 0),
  };
}

/** Ask for a description; the text of the answer as it came. */
export function askToDescribe(call: AiCall): Promise<AiOutcome<string>> {
  const { provider, model, apiKey } = call;
  const options = {
    apiKey,
    fetch: call.fetch,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_ANSWER_BYTES,
  };
  const at = new Date();
  const costOf = (units: TokenUnits | null) =>
    units === null ? null : tokenCost(provider, model, units, at);
  return outcomeOf(async () => {
    if (provider === "openai") {
      const answer = await createJsonResponse(
        {
          model,
          text: call.text,
          schema: ANSWER_SCHEMA,
          schemaName: "file",
          maxOutputTokens: MAX_OUTPUT_TOKENS,
        },
        options,
      );
      const { input_tokens: input, output_tokens: output } = answer.usage ?? {};
      const units =
        input === undefined || output === undefined
          ? null
          : { input_text_tokens: input, output_text_tokens: output };
      return { value: responseText(answer), usage: { input, output }, costUsd: costOf(units) };
    }
    const { image } = call;
    const answer = await generateContent(
      {
        model,
        contents: [
          {
            role: "user",
            parts: [
              ...(image ? [{ inlineData: { mimeType: image.mime, data: image.base64 } }] : []),
              { text: call.text },
            ],
          },
        ],
        generationConfig: {
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          responseMimeType: "application/json",
          responseJsonSchema: ANSWER_SCHEMA,
          mediaResolution: "MEDIA_RESOLUTION_MEDIUM",
          // 3.8 Flash has no level below LOW.
          thinkingConfig: { thinkingLevel: model === "gemini-3.8-flash" ? "LOW" : "MINIMAL" },
        },
      },
      options,
    );
    const units = geminiUnits(answer.usageMetadata);
    return {
      value: extractText(answer),
      usage: { input: answer.usageMetadata?.promptTokenCount, output: units?.output_text_tokens },
      costUsd: costOf(units),
    };
  });
}

export interface EmbedCall extends Omit<AiCall, "image"> {
  dimensions: number;
  timeoutMs?: number;
}

/** Ask for the numbers of a text. An answer in another form was charged, but is of no use. */
export function askToEmbed(call: EmbedCall): Promise<AiOutcome<number[]>> {
  const { provider, model, text, dimensions, apiKey } = call;
  const options = {
    apiKey,
    fetch: call.fetch,
    timeoutMs: call.timeoutMs ?? TIMEOUT_MS,
    maxBytes: MAX_ANSWER_BYTES,
  };
  const at = new Date();
  return outcomeOf(async () => {
    let values: number[] | undefined;
    let input: number | undefined;
    if (provider === "openai") {
      const answer = await createEmbedding({ model, text, dimensions }, options);
      values = answer.data?.[0]?.embedding;
      input = answer.usage?.prompt_tokens;
    } else {
      const answer = await embedContent({ model, parts: [{ text }], dimensions }, options);
      values = answer.embedding?.values;
      input = answer.usageMetadata?.promptTokenCount;
    }
    const usable = values?.length === dimensions && values.every(Number.isFinite);
    return {
      value: usable ? (values as number[]) : [],
      usage: { input },
      costUsd:
        input === undefined ? null : tokenCost(provider, model, { input_text_tokens: input }, at),
    };
  });
}
