/**
 * Keeps the worker suites offline for OpenRouter: the model catalogue's price
 * fallback reads openrouter.ai through the global fetch when a test passes no
 * fetch of its own. Those reads answer 503 here, and the in-memory copy is
 * dropped before each test so no test sees another's (or live) data.
 */

import { beforeEach } from "vitest";
import { resetOpenRouterPrices } from "../src/jobs/openrouter-prices.js";

const realFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) =>
  String(input instanceof Request ? input.url : input).startsWith("https://openrouter.ai/")
    ? Promise.resolve(new Response("offline in tests", { status: 503 }))
    : realFetch(input, init)) as typeof fetch;

beforeEach(() => resetOpenRouterPrices());
