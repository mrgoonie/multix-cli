/** Model choice and output bound of the extraction, shared with the cost estimate. */

export const EXTRACT_MODEL_DEFAULT = "gemini-3.8-flash";
export const EXTRACT_MODELS = [EXTRACT_MODEL_DEFAULT, "gemini-3.5-flash-lite"] as const;
/** Bounds what one answer, thinking included, can cost. */
export const EXTRACT_MAX_OUTPUT_TOKENS = 16_384;
