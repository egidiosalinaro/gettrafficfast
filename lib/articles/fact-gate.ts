import type { SupabaseClient } from "@supabase/supabase-js";
import type { GateContext } from "@/lib/content/quality/claims";
import { factGateIssues } from "@/lib/content/quality/gates";
import type { CanonicalArticle, PipelineIssue } from "@/lib/content/types";
import { escapeHtml } from "@/lib/publishing/types";
import { canonicalMetaDescription, canonicalMetaTitle } from "@/lib/publishing/seo";
import { parseVoiceSettings } from "@/lib/voice/settings";

/**
 * The fact gate (lib/content/quality/facts.ts) for a change to an article
 * that is already written: a person's pasted body (`update_article`, where
 * it answers with warnings), and the automatic updates of a live article
 * (Push page 3, the overlap fixes, the scheduled refresh), where it refuses
 * the change.
 *
 * Only what the change ADDS is read: a claim or a name the article already
 * carried is not the change's doing, and holding a link insertion for it
 * would stop every improvement to an older page. A name is "already
 * carried" when the previous document names it; a claim, when the previous
 * document makes the same one.
 */

/** What the gate checks a site's article against: Facts for articles, About you, the business profile. */
export async function siteGateContext(supabase: SupabaseClient, businessId: string | null, keyword = ""): Promise<GateContext> {
  if (!businessId) return { facts: "", keyword };
  const { data: business } = await supabase
    .from("businesses")
    .select("name, niche, description, website_url, voice_settings")
    .eq("id", businessId)
    .maybeSingle();
  const voice = parseVoiceSettings(business?.voice_settings);
  return {
    businessName: (business?.name as string | undefined) ?? undefined,
    websiteUrl: (business?.website_url as string | undefined) ?? undefined,
    facts: voice.articleFacts.trim(),
    privateFacts: voice.aboutYou.trim(),
    profile: [business?.niche, business?.description].filter(Boolean).join("\n"),
    keyword,
  };
}

type GateDocument = Pick<CanonicalArticle, "title" | "bodyHtml"> & Partial<CanonicalArticle>;

/** The document as the gate reads it: the headline, the search title and description, then the body. */
export function gateHtml(canonical: GateDocument): string {
  const meta = [canonicalMetaTitle(canonical as CanonicalArticle), canonicalMetaDescription(canonical as CanonicalArticle)]
    .filter((line): line is string => Boolean(line) && line !== canonical.title)
    .map((line) => `<p>${escapeHtml(line)}</p>`)
    .join("\n");
  return `<h1>${escapeHtml(canonical.title ?? "")}</h1>\n${meta}\n${canonical.bodyHtml ?? ""}`;
}

/** The fact-gate issues `next` raises that `previous` did not already carry. Pure. */
export function newFactIssues(
  next: GateDocument,
  previous: GateDocument | null,
  context: GateContext
): PipelineIssue[] {
  const before = previous ? gateHtml(previous) : "";
  // A name the live page already carried is a name the change did not add.
  const withPrevious: GateContext = { ...context, evidence: [context.evidence ?? "", before.replace(/<[^>]+>/g, " ")].join("\n") };
  const issues = factGateIssues(gateHtml(next), withPrevious, context.keyword);
  if (!previous) return issues;
  const old = new Set(
    factGateIssues(before, context, context.keyword)
      .flatMap((issue) => (issue.evidence ?? "").split(", "))
      .map((item) => item.trim().toLowerCase())
      .filter(Boolean)
  );
  return issues
    .map((issue) => {
      if (issue.code !== "UNSUPPORTED_CLAIM") return issue;
      const added = (issue.evidence ?? "").split(", ").filter((claim) => claim && !old.has(claim.trim().toLowerCase()));
      return added.length > 0 ? { ...issue, evidence: added.join(", ") } : null;
    })
    .filter((issue): issue is PipelineIssue => issue !== null);
}

/** The issues as one sentence for a refusal or a record. */
export function factIssuesLine(issues: PipelineIssue[]): string {
  return issues.map((issue) => issue.message).join(" | ").slice(0, 1500);
}
