/** Answers of an embedding model that knows a few ideas in English and Vietnamese, and nothing else. */

import type { Sent } from "./ai-setup.js";

const IDEAS = [
  ["fox", "cáo", "wild animal", "thú hoang"],
  ["snow", "tuyết", "winter", "mùa đông"],
  ["beach", "biển", "seaside", "bãi cát"],
  ["invoice", "hóa đơn", "bill to pay"],
];

const textOf = ({ body }: Sent): string => body.input ?? body.content.parts[0].text;

/** One direction for every idea of a text, and a little of one that all texts share. */
export function vectorOf(text: string, dimensions = 768): number[] {
  const vector = new Array<number>(dimensions).fill(0);
  vector[dimensions - 1] = 0.2;
  IDEAS.forEach((words, i) => {
    if (words.some((word) => text.toLowerCase().includes(word))) vector[i] = 1;
  });
  return vector;
}

export const embedded = async (request: Sent): Promise<Response> =>
  request.url.includes("openai")
    ? Response.json({
        data: [{ index: 0, embedding: vectorOf(textOf(request)) }],
        usage: { prompt_tokens: 20 },
      })
    : Response.json({
        embedding: { values: vectorOf(textOf(request)) },
        usageMetadata: { promptTokenCount: 20 },
      });

export const sentText = textOf;
