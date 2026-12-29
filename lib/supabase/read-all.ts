/**
 * Every row of a read, page by page.
 *
 * PostgREST answers at most 1,000 rows a request, whatever `.limit()` asks
 * for, and says nothing when it cut the answer short: a read of a table that
 * grows every day (content_metrics, ai_citations, search_queries) silently
 * loses the rows past the first thousand. Any such read goes through here.
 *
 * `page` builds the query afresh for each range and must order it by columns
 * that identify a row (a date plus the id, not the date alone): with ties,
 * Postgres may order two pages differently, and a row is then read twice
 * while another is never read.
 */

export const READ_PAGE_ROWS = 1000;

type Row = Record<string, unknown>;

export interface ReadAllOptions {
  /** Prefixes the message of a read error: what was being read. */
  label?: string;
  /** Rows read at most, for a read that is bounded on purpose; every row otherwise. */
  max?: number;
}

/** Throws when a page cannot be read: part of the rows is never returned as if it were all of them. */
export async function readAllRows(
  page: (from: number, to: number) => PromiseLike<{ data: unknown; error: unknown }>,
  options: ReadAllOptions = {}
): Promise<Row[]> {
  const max = options.max ?? Number.POSITIVE_INFINITY;
  const rows: Row[] = [];
  for (let from = 0; from < max; from += READ_PAGE_ROWS) {
    const size = Math.min(READ_PAGE_ROWS, max - from);
    const { data, error } = await page(from, from + size - 1);
    if (error) {
      const message = String((error as { message?: unknown }).message ?? error);
      throw new Error(options.label ? `${options.label}: ${message}` : message);
    }
    const batch = (Array.isArray(data) ? data : []) as Row[];
    for (const row of batch) rows.push(row);
    if (batch.length < size) break;
  }
  return rows;
}
