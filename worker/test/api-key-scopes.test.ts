import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  API_KEY_SCOPES,
  DEFAULT_API_KEY_SCOPES,
  LEGACY_API_KEY_SCOPES,
  RESOURCE_SCOPES,
  UNMAPPED_RESOURCE_SCOPE,
  alsoRequiredScope,
  effectiveScopes,
  parseApiKeyScopes,
  requiredScope,
} from "../src/accounts/api-key-scopes.js";

const ROUTER = readFileSync(new URL("../src/api/api-router.ts", import.meta.url), "utf8");

describe("API key scopes per resource", () => {
  it("maps every resource the router serves to a scope", () => {
    const routed = new Set(
      [...ROUTER.matchAll(/\bresource === "([^"]+)"/g)].map((match) => match[1] as string),
    );
    expect(routed.size).toBeGreaterThan(5);
    routed.delete("me");
    for (const resource of routed) {
      expect(Object.hasOwn(RESOURCE_SCOPES, resource), `${resource} has no scope`).toBe(true);
    }
  });

  it("needs no scope only for /me and a key revoking itself", () => {
    expect(requiredScope(["me"], "GET")).toBeNull();
    expect(requiredScope(["api-keys", "key-1"], "DELETE", "key-1")).toBeNull();
    expect(requiredScope(["api-keys", "key-2"], "DELETE", "key-1")).toBe("account");
    expect(requiredScope(["api-keys", "key-1"], "DELETE")).toBe("account");
    expect(requiredScope(["workflow-authorizations"], "POST")).toBe("workflows:authorize");
  });

  it("gives keys no usage scope unless it was chosen, and keeps the three apart", () => {
    const chosenOnly = ["workflows:authorize", "usage", "usage:import", "usage:manage"];
    for (const scope of chosenOnly) {
      expect(LEGACY_API_KEY_SCOPES).not.toContain(scope);
      expect(DEFAULT_API_KEY_SCOPES).not.toContain(scope);
      expect(effectiveScopes(undefined)).not.toContain(scope);
    }
    expect(requiredScope(["usage", "summary"], "GET")).toBe("usage");
    expect(requiredScope(["usage", "import"], "POST")).toBe("usage:import");
    expect(requiredScope(["usage", "events", "e1", "adjustments"], "POST")).toBe("usage:manage");
    expect(requiredScope(["usage"], "DELETE")).toBe("usage:manage");
    expect(requiredScope(["budgets"], "GET")).toBe("usage");
    expect(requiredScope(["budgets", "b1"], "PATCH")).toBe("usage:manage");
  });

  it("gives keys no library scope unless it was chosen, and separates reading from changing", () => {
    for (const scope of ["library:read", "library:write", "library:share", "library:ai"]) {
      expect(API_KEY_SCOPES).toContain(scope);
      expect(LEGACY_API_KEY_SCOPES).not.toContain(scope);
      expect(DEFAULT_API_KEY_SCOPES).not.toContain(scope);
      expect(effectiveScopes(undefined)).not.toContain(scope);
    }
    expect(requiredScope(["library", "assets"], "GET")).toBe("library:read");
    expect(requiredScope(["library", "shares"], "GET")).toBe("library:read");
    expect(requiredScope(["library", "shares"], "POST")).toBe("library:share");
    expect(requiredScope(["library", "shares", "shr_1"], "DELETE")).toBe("library:share");
    expect(requiredScope(["library", "backfill"], "POST")).toBe("library:write");
    expect(requiredScope(["library", "assets", "a"], "DELETE")).toBe("library:write");
    expect(requiredScope(["library", "ai"], "GET")).toBe("library:read");
    expect(requiredScope(["library", "ai", "preview"], "POST")).toBe("library:read");
    for (const parts of [["jobs"], ["jobs", "ai_1", "retry"], []]) {
      expect(requiredScope(["library", "ai", ...parts], "POST")).toBe("library:ai");
    }
    expect(requiredScope(["library", "ai", "results"], "DELETE")).toBe("library:ai");
    expect(requiredScope(["library", "ai"], "PATCH")).toBe("library:ai");
    expect(alsoRequiredScope(["library", "ai"], "PATCH")).toBe("usage:manage");
    expect(alsoRequiredScope(["library", "ai", "jobs"], "POST")).toBeNull();
  });

  it("requires a scope no key can hold for resources without a mapping", () => {
    for (const parts of [[], ["nope"], ["toString"], ["__proto__"], ["constructor", "x"]]) {
      expect(requiredScope(parts, "GET"), parts.join("/")).toBe(UNMAPPED_RESOURCE_SCOPE);
    }
    expect(API_KEY_SCOPES).not.toContain(UNMAPPED_RESOURCE_SCOPE);
    expect(parseApiKeyScopes([UNMAPPED_RESOURCE_SCOPE])).toBeNull();
    expect(effectiveScopes([...API_KEY_SCOPES, UNMAPPED_RESOURCE_SCOPE])).toEqual([
      ...API_KEY_SCOPES,
    ]);
  });
});
