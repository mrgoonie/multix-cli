/** The logo mark, for browsers that ask for /favicon.ico on their own. */

const FAVICON =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 22 22"><rect width="22" height="22" rx="5" fill="#060709"/><g fill="#8f96a3"><circle cx="5" cy="5" r="1.4"/><circle cx="11" cy="5" r="1.4"/><circle cx="17" cy="5" r="1.4"/><circle cx="5" cy="11" r="1.4"/><circle cx="17" cy="11" r="1.4"/><circle cx="5" cy="17" r="1.4"/><circle cx="17" cy="17" r="1.4"/></g><circle cx="11" cy="11" r="2.6" fill="#fff"/><circle cx="11" cy="17" r="1.8" fill="#c9d2e2"/></svg>';

export const FAVICON_PATH = "/favicon.ico";

export function faviconResponse(): Response {
  return new Response(FAVICON, {
    headers: {
      "content-type": "image/svg+xml",
      "cache-control": "public, max-age=86400",
      "x-content-type-options": "nosniff",
    },
  });
}
