/**
 * Environment for smoke-test child processes that must not reach a paid API or
 * write into the user's real output directory.
 */

import path from "node:path";

/** Gemini/Google and fal credentials, and output and state locations inherited from the parent shell. */
const STRIPPED =
  /^(GEMINI_API_KEY(_\w+)?|GOOGLE_\w+|FAL_KEY|FALAI_KEY|MULTIX_OUTPUT_DIR|MULTIX_CACHE_DIR|MULTIX_(HISTORY|CATALOG)_FILE|MULTIX_PRESETS?(_FILE)?)$/i;

/**
 * Copy the parent env without Gemini/Google or fal keys, then pin temp and output
 * directories to `tmp`, and the home directory (cache, history, presets) under it. Pass with `extendEnv: false` so nothing else leaks back in.
 */
export function isolatedEnv(tmp: string): NodeJS.ProcessEnv {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !STRIPPED.test(name)),
  );
  const home = path.join(tmp, "home");
  return {
    ...env,
    HOME: home,
    USERPROFILE: home,
    MULTIX_DISABLE_HOME_ENV: "1",
    // `catalog models|show` would read OpenRouter's public listings for its price fallback.
    MULTIX_OPENROUTER_FALLBACK: "off",
    MULTIX_PRICE_FEED: "off",
    MULTIX_OUTPUT_DIR: tmp,
    TMP: tmp,
    TEMP: tmp,
    TMPDIR: tmp,
  };
}
