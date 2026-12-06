import { indexNowKey } from "@/lib/providers/indexnow";

/**
 * The IndexNow key file. Served at `/<INDEXNOW_KEY>.txt` through a rewrite
 * (next.config.ts, `indexNowRewrites`): the protocol checks that the site
 * owns the key by fetching that file, whose body is the key itself. Public
 * on purpose: the key proves ownership of the host, it is not a secret.
 * Without a key this answers 404 and no rewrite points here.
 */
export const dynamic = "force-static";

export function GET(): Response {
  const key = indexNowKey();
  if (!key) return new Response("Not found", { status: 404 });
  return new Response(key, {
    headers: {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "public, max-age=0, s-maxage=86400",
    },
  });
}
