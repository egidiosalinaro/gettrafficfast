import type { ApiKeyScope } from "@/lib/api-keys";

/**
 * What each scope lets a credential do, in the words a person reads when
 * they choose: on a new API key (Settings → Claude and API) and on the consent
 * screen an app such as claude.ai sends them to (/oauth/authorize). One
 * list, so the two cannot describe the same permission differently.
 * A plain module, not a client one, so a server component can read it.
 */
export const SCOPE_COPY: ReadonlyArray<{ id: ApiKeyScope; label: string; detail: string }> = [
  { id: "read", label: "Read", detail: "See your sites, articles, keywords, replies and results." },
  {
    id: "write",
    label: "Write",
    detail:
      "Change your data and do the work: drafts, articles, publishing, posting on X when you confirm. Included in your plan; daily caps still apply.",
  },
];
