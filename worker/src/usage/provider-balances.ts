/**
 * Live account balances from the providers that document a read-only endpoint
 * for them, usable with the key the account saved. Every other provider the
 * account has a key for is reported as `unsupported`; providers without a key
 * are left out.
 *
 * Runtime-neutral (no node:* imports): the caller passes fetch and the keys.
 * Results never carry response bodies or key values, only fixed wording.
 */

import { RUNWAY_API_VERSION } from "../../../src/providers/runway/models.js";
import type { ProviderKeys, ProviderSecretName } from "../provider-secret-names.js";
import type { BalanceReading, ProviderBalance } from "./usage-types.js";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const BALANCE_TIMEOUT_MS = 10_000;

/** Ledger provider (CLI command group) of each credential; identifiers that are not keys are absent. */
const PROVIDER_OF: Partial<Record<ProviderSecretName, string>> = {
  GEMINI_API_KEY: "gemini",
  OPENROUTER_API_KEY: "openrouter",
  OPENAI_API_KEY: "openai",
  MINIMAX_API_KEY: "minimax",
  LEONARDO_API_KEY: "leonardo",
  BYTEPLUS_API_KEY: "byteplus",
  ARK_API_KEY: "byteplus",
  ELEVENLABS_API_KEY: "elevenlabs",
  FAL_KEY: "fal",
  FALAI_KEY: "fal",
  FISH_API_KEY: "fish",
  VIENEU_API_KEY: "vieneu",
  WAVESPEED_API_KEY: "wavespeed",
  ATLASCLOUD_API_KEY: "atlas",
  REPLICATE_API_TOKEN: "replicate",
  REPLICATE_API_KEY: "replicate",
  RUNWAYML_API_SECRET: "runway",
  HEYGEN_API_KEY: "heygen",
  SUME_API_KEY: "sume",
  TOPVIEW_API_KEY: "topview",
  TOAPIS_API_KEY: "toapis",
  ITERACOMPUTE_API_KEY: "iteracompute",
  META_API_KEY: "meta",
  CLOUDFLARE_API_TOKEN: "cloudflare",
};

type Reading = Pick<ProviderBalance, "kind" | "unit" | "remaining" | "used" | "limit">;
type Json = Record<string, unknown>;

/** A failed lookup with fixed wording, so nothing from the provider reaches the caller. */
class BalanceFailure extends Error {
  constructor(
    readonly status: "forbidden" | "error",
    detail: string,
  ) {
    super(detail);
  }
}

const obj = (value: unknown): Json =>
  value !== null && typeof value === "object" ? (value as Json) : {};
const num = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;

async function getJson(
  fetch: FetchLike,
  url: string,
  headers: Record<string, string>,
): Promise<Json> {
  let response: Response;
  try {
    response = await fetch(url, {
      method: "GET",
      headers: { accept: "application/json", ...headers },
      // A redirect could carry the key to another host.
      redirect: "manual",
      signal: AbortSignal.timeout(BALANCE_TIMEOUT_MS),
    });
  } catch {
    throw new BalanceFailure("error", "The provider could not be reached");
  }
  if (response.status === 401 || response.status === 403) {
    throw new BalanceFailure("forbidden", "The provider refused the saved key");
  }
  if (!response.ok) {
    throw new BalanceFailure("error", `The provider answered HTTP ${response.status}`);
  }
  try {
    return obj(await response.json());
  } catch {
    throw new BalanceFailure("error", "The provider sent an unreadable answer");
  }
}

const unexpected = () => new BalanceFailure("error", "The provider sent an unexpected answer");
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });

/** Only an amount left is reported: no total, no running use. */
function left(value: unknown, unit: "USD" | "credits" | "tokens"): Reading {
  const remaining = num(value);
  if (remaining === null) throw unexpected();
  const kind = unit === "USD" ? "cash" : unit === "credits" ? "credits" : "subscription_quota";
  return { kind, unit, remaining, used: null, limit: null };
}

interface Reader {
  url: string;
  /** Request headers; null when a companion setting of the key is missing. */
  headers: (key: string, keys: ProviderKeys) => Record<string, string> | null;
  read: (body: Json) => Reading;
}

/** Providers whose own documentation describes the endpoint and the fields read here. */
const READERS: Record<string, Reader> = {
  // https://openrouter.ai/docs/api/api-reference/credits/get-credits
  openrouter: {
    url: "https://openrouter.ai/api/v1/credits",
    headers: bearer,
    read: (body) => {
      const limit = num(obj(body.data).total_credits);
      const used = num(obj(body.data).total_usage);
      if (limit === null || used === null) throw unexpected();
      return { kind: "cash", unit: "USD", remaining: limit - used, used, limit };
    },
  },
  // https://elevenlabs.io/docs/api-reference/user/subscription/get
  elevenlabs: {
    url: "https://api.elevenlabs.io/v1/user/subscription",
    headers: (key) => ({ "xi-api-key": key }),
    read: (body) => {
      const used = num(body.character_count);
      const limit = num(body.character_limit);
      if (used === null || limit === null) throw unexpected();
      const remaining = Math.max(limit - used, 0);
      return { kind: "subscription_quota", unit: "characters", remaining, used, limit };
    },
  },
  // https://fal.ai/docs/platform-apis/v1/account/billing (the key needs billing:usage:read)
  fal: {
    url: "https://api.fal.ai/v1/account/billing?expand=credits",
    headers: (key) => ({ authorization: `Key ${key}` }),
    read: (body) => {
      const credits = obj(body.credits);
      if (credits.currency !== "USD") throw unexpected();
      return left(credits.current_balance, "USD");
    },
  },
  // https://docs.fish.audio/api-reference/endpoint/wallet/get-api-credit (credit is a decimal string)
  fish: {
    url: "https://api.fish.audio/wallet/self/api-credit",
    headers: bearer,
    read: (body) =>
      left(
        typeof body.credit === "string" && body.credit.trim() ? Number(body.credit) : body.credit,
        "USD",
      ),
  },
  // https://developers.heygen.com/reference/get-current-user
  heygen: {
    url: "https://api.heygen.com/v3/users/me",
    headers: (key) => ({ "x-api-key": key }),
    read: (body) => {
      const data = obj(body.data);
      const wallet = obj(data.wallet);
      if (wallet.currency === "usd") return left(wallet.remaining_balance, "USD");
      if (wallet.currency === "credits") return left(wallet.remaining_balance, "credits");
      return left(obj(data.usage_based).remaining_credits, "credits");
    },
  },
  // https://docs.dev.runwayml.com/api/ (GET /v1/organization)
  runway: {
    url: "https://api.dev.runwayml.com/v1/organization",
    headers: (key) => ({ ...bearer(key), "x-runway-version": RUNWAY_API_VERSION }),
    read: (body) => left(body.creditBalance, "credits"),
  },
  // https://docs.sume.com/dashboard/usage.md
  sume: {
    url: "https://api.sume.com/v1/balance",
    headers: bearer,
    read: (body) => left(obj(obj(body.data).balance).available_credits, "credits"),
  },
  // https://docs.topview.ai/reference/query_user_credit.md (result.apiKeyMap holds keys: never read)
  topview: {
    url: "https://api.topview.ai/user/credit/detail",
    headers: (key, keys) => {
      const uid = keys.TOPVIEW_UID?.trim();
      return uid ? { ...bearer(key), "topview-uid": uid } : null;
    },
    read: (body) => left(obj(body.result).remainCredit, "credits"),
  },
  // https://docs.vieneu.io/openapi.json (spendableTokens: what this key can still spend in total)
  vieneu: {
    url: "https://api.vieneu.io/api/v1/balance",
    headers: bearer,
    read: (body) => left(body.spendableTokens, "tokens"),
  },
  // https://wavespeed.ai/docs/docs-common-api/balance
  wavespeed: {
    url: "https://api.wavespeed.ai/api/v3/balance",
    headers: bearer,
    read: (body) => left(obj(body.data).balance, "USD"),
  },
};

export interface BalanceOptions {
  /** When each key was saved. */
  savedAt?: Partial<Record<ProviderSecretName, number>>;
  /** Providers to leave alone in this check. */
  skip?: readonly string[];
}

/** One reading per provider the account has a key for, sorted by provider; `now` stamps it. */
export async function fetchProviderBalances(
  keys: ProviderKeys,
  fetch: FetchLike,
  now: number,
  options: BalanceOptions = {},
): Promise<BalanceReading[]> {
  // First key per provider wins: primary names come before fallbacks in PROVIDER_OF.
  const keyOf = new Map<string, { key: string; savedAt: number | null }>();
  for (const [name, provider] of Object.entries(PROVIDER_OF)) {
    const key = keys[name as ProviderSecretName]?.trim();
    if (provider && key && !keyOf.has(provider) && !options.skip?.includes(provider)) {
      keyOf.set(provider, { key, savedAt: options.savedAt?.[name as ProviderSecretName] ?? null });
    }
  }
  return Promise.all(
    [...keyOf]
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(async ([provider, { key, savedAt }]): Promise<BalanceReading> => {
        const failed = (status: ProviderBalance["status"], detail: string): BalanceReading => ({
          provider,
          status,
          checkedAt: now,
          kind: null,
          unit: null,
          remaining: null,
          used: null,
          limit: null,
          detail,
          observedAt: null,
          source: null,
          keySavedAt: savedAt,
        });
        const reader = READERS[provider];
        if (!reader) {
          return failed("unsupported", "This provider has no balance endpoint multix can read");
        }
        const headers = reader.headers(key, keys);
        if (!headers)
          return failed("no_key", "The account ID that goes with this key is not saved");
        try {
          const reading = reader.read(await getJson(fetch, reader.url, headers));
          const url = new URL(reader.url);
          return {
            ...failed("ok", ""),
            ...reading,
            detail: null,
            observedAt: now,
            source: url.host + url.pathname,
          };
        } catch (error) {
          return error instanceof BalanceFailure
            ? failed(error.status, error.message)
            : failed("error", "The balance could not be read");
        }
      }),
  );
}
