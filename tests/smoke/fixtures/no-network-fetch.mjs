// Preloaded with `node --import` by smoke tests that must send nothing: every
// fetch fails at once, as on a machine without network, instead of reaching a
// real API (for example Atlas Cloud's public 3D price list).
globalThis.fetch = async () => {
  throw new TypeError("fetch failed: network is disabled in this smoke test");
};
