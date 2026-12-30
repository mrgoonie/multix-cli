/** Shared bounds for the QA budget and portable run validation. */
export const HELIUM_MAX_INPUT_TOKENS = 16_384;
export const HELIUM_MAX_OUTPUT_TOKENS = 2_048;

/** Standard list price including thinking. https://aistudio.google.com/docs/pricing#gemini-helium */
export function heliumCostUsd(inputTokens: number, outputTokens: number): number {
  return (inputTokens * 1.5 + outputTokens * 7.5) / 1_000_000;
}

export const HELIUM_MAX_COST_USD = heliumCostUsd(HELIUM_MAX_INPUT_TOKENS, HELIUM_MAX_OUTPUT_TOKENS);
