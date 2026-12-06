/**
 * What a stranger may open on gettrafficfa.st, and what needs a sign-in.
 *
 * The middleware sends a signed-out visitor to sign-up only on the signed-in
 * product (`APP_PREFIXES`, `requiresSignIn`). Every other path is left to
 * the router: a public page answers 200, a path that does not exist answers
 * 404. Until 2026-12-05 every non-public path went to sign-up, so a crawler
 * asking for /ai.txt or a mistyped URL got a 307 to an HTML form, which
 * reads as a soft redirect of a file that is not there. Earlier still,
 * /sitemap.xml was not on the public list and Google read the registration
 * form as the sitemap.
 */

/**
 * `/auth/set-password` is where the reviewer account's set-password email
 * lands (lib/password-login.ts): its session may be in the URL fragment,
 * which the server never sees, so it cannot wait behind the sign-in redirect.
 */
const AUTH_PREFIXES = ["/auth/sign-up", "/auth/confirm", "/auth/error", "/auth/set-password"];

/** Indexed, and listed for crawlers. Checkout return pages are reachable but not these. */
export const CRAWLABLE_PREFIXES = [
  "/pricing",
  "/about",
  "/blog",
  "/docs",
  "/privacy-policy",
  "/terms-and-conditions",
] as const;

/**
 * Files a crawler must be allowed to fetch although the rest of the site is
 * closed to it. robots.txt disallows "/", and until 2026-11-10 that covered
 * these too: Google will not show a favicon it may not crawl, X will not
 * show a card image it may not fetch, and a page whose CSS and JS are
 * blocked is rendered without them. The middleware already serves them to
 * anyone; this list is only for robots.txt.
 */
export const CRAWLABLE_ASSETS = [
  "/favicon.ico",
  "/icon.svg",
  "/icon.png",
  "/apple-icon.png",
  "/og/",
  "/_next/static/",
  "/_next/image",
] as const;

/**
 * The plain-text map of the public site for language models
 * (app/llms.txt/route.ts, docs/BLOG.md "llms.txt"). Open to anyone, and
 * allowed in robots.txt although "/" is not.
 */
export const LLMS_TXT_PATH = "/llms.txt";

/**
 * Files a browser fetches without the session cookie. A manifest is fetched
 * with credentials omitted, so behind the sign-up redirect the home-screen
 * app would get an HTML page instead (app/manifest.ts).
 */
const ANONYMOUS_FILES = ["/sitemap.xml", "/robots.txt", "/manifest.webmanifest", LLMS_TXT_PATH];

/**
 * The OAuth authorization server (docs/API.md "Connect from claude.ai").
 * Its metadata, registration, token and revocation endpoints are called by
 * a machine with no cookie; the consent page checks the session itself and
 * sends a person who is not signed in to sign-up with `next` set, so they
 * come back to the same authorization request. The middleware's own
 * redirect would drop it.
 */
const OAUTH_PREFIXES = ["/.well-known/", "/oauth/"];

/**
 * The signed-in product: every top-level section of `app/(app)`. A
 * signed-out visitor is sent to sign-up from these (and anything under
 * them), as before. Each page also checks the session itself
 * (`requireAppAccess`, lib/app-access.ts); this list only decides where the
 * middleware redirects. tests/public-paths.test.ts reads `app/` and fails
 * when a section is added without being listed here or made public.
 */
export const APP_PREFIXES = [
  "/content",
  "/dashboard",
  "/growth",
  "/keywords",
  "/placements",
  "/settings",
  "/today",
] as const;

const underPrefix = (pathname: string, prefix: string): boolean =>
  pathname === prefix || pathname.startsWith(`${prefix}/`);

/** True on the signed-in product's paths. */
export function isAppPath(pathname: string): boolean {
  return APP_PREFIXES.some((prefix) => underPrefix(pathname, prefix));
}

/**
 * True when a signed-out visitor must be sent to sign-up: a product path
 * that is not also public. Anything else goes on to the router, which
 * renders the page or a 404.
 */
export function requiresSignIn(pathname: string): boolean {
  return isAppPath(pathname) && !isPublicPath(pathname);
}

/**
 * Removed pages that still answer a permanent redirect
 * (lib/legacy-redirects.ts) and that Google keeps in its index: allowed in
 * robots.txt so a crawler can read the redirect instead of keeping the old
 * URL as "blocked by robots.txt". Temporary, added 2026-12-05 for the
 * Citation Index (removed 2026-11-16): take these out once Search Console no
 * longer reports impressions for them.
 */
export const CRAWLABLE_REDIRECTS = ["/citation-index", "/citation-index/methodology"] as const;

export function isPublicPath(pathname: string): boolean {
  if (pathname === "/" || ANONYMOUS_FILES.includes(pathname)) return true;
  if (AUTH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  if (OAUTH_PREFIXES.some((prefix) => pathname.startsWith(prefix))) return true;
  return CRAWLABLE_PREFIXES.some((prefix) => underPrefix(pathname, prefix));
}
