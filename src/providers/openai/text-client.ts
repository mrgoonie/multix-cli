/**
 * OpenAI text and embedding calls that also run outside Node (a Cloudflare
 * Worker): the key and `fetch` are passed in, and nothing is retried here.
 */

import { type FetchLike, fetchJson } from "../../core/fetch-json.js";

const BASE = "https://api.openai.com/v1";

export interface OpenAiTextOptions {
  apiKey: string;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxBytes?: number;
}

export interface OpenAiResponse {
  status?: string;
  output?: Array<{ type?: string; content?: Array<{ type?: string; text?: string }> }>;
  usage?: { input_tokens?: number; output_tokens?: number };
}

function post<T>(path: string, body: unknown, opts: OpenAiTextOptions): Promise<T> {
  const { apiKey, ...read } = opts;
  return fetchJson<T>({
    ...read,
    url: `${BASE}/${path}`,
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body,
  });
}

/** One answer in the shape of `schema`, without reasoning; OpenAI keeps no copy of it. */
export function createJsonResponse(
  req: {
    model: string;
    text: string;
    schema: Record<string, unknown>;
    schemaName: string;
    maxOutputTokens: number;
  },
  opts: OpenAiTextOptions,
): Promise<OpenAiResponse> {
  return post(
    "responses",
    {
      model: req.model,
      input: req.text,
      store: false,
      reasoning: { effort: "none" },
      max_output_tokens: req.maxOutputTokens,
      text: {
        format: { type: "json_schema", name: req.schemaName, strict: true, schema: req.schema },
      },
    },
    opts,
  );
}

export const responseText = (response: OpenAiResponse): string =>
  (response.output ?? [])
    .flatMap((item) => item.content ?? [])
    .map((part) => (part.type === "output_text" ? (part.text ?? "") : ""))
    .join("");

export interface OpenAiEmbedding {
  data?: Array<{ embedding?: number[] }>;
  usage?: { prompt_tokens?: number };
}

export function createEmbedding(
  req: { model: string; text: string; dimensions: number },
  opts: OpenAiTextOptions,
): Promise<OpenAiEmbedding> {
  return post(
    "embeddings",
    { model: req.model, input: req.text, dimensions: req.dimensions, encoding_format: "float" },
    opts,
  );
}
