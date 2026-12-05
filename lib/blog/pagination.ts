/**
 * The /blog index in pages: /blog is page 1, /blog/page/2 and on are the
 * older posts. Each page links every other page with a plain link, so a
 * crawler reaches every post from the index (before 2026-12-05 the index
 * stopped at the 50 newest, with no next page).
 *
 * Path segments, not `?page=`: a query string would make the page render
 * per request, and the index is served from the CDN.
 */

export const POSTS_PER_PAGE = 30;

export function pageCount(total: number, perPage: number = POSTS_PER_PAGE): number {
  return Math.max(1, Math.ceil(total / perPage));
}

export function pagePath(page: number): string {
  return page <= 1 ? "/blog" : `/blog/page/${page}`;
}

export function pageSlice<T>(items: readonly T[], page: number, perPage: number = POSTS_PER_PAGE): T[] {
  return items.slice((page - 1) * perPage, page * perPage);
}

/** A page number from its path segment; null when it is not a whole number of 2 or more. */
export function parsePageParam(value: string): number | null {
  if (!/^[1-9][0-9]*$/.test(value)) return null;
  const page = Number(value);
  return page >= 2 ? page : null;
}
