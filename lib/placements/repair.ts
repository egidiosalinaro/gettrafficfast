import {
  auditDraft,
  campaignMention,
  isAdvisory,
  asksForOneRewrite,
  lengthLimit,
  fitXLength,
  sentenceRefusal,
  sentenceStart,
  straightQuotes,
  tellsIn,
  withoutTells,
  type AuditContext,
  type AuditResult,
  type DraftForAudit,
} from "./audit";
import { variantNamesBusiness } from "./link";
import { splitOriginalPost } from "./original-post";
import { isOriginalPost } from "./workflow";

/**
 * Repair: what code can fix in a draft without paying a model.
 *
 * The gate is deterministic and most of its refusals quote the words that
 * tripped them: a sales close ("definitely worth"), a marketing phrase, the
 * "I use X for that" line, the product's name or a URL in a reply, a model's
 * tell, a sentence with a number nobody declared, a text over the platform's
 * limit, sentence case under notes that ask for lowercase. Each of these is
 * mechanical. The model, told about them, often writes them again; the owner
 * then saw "No draft was saved, because none passed the check" over one
 * phrase (6 December 2026). So the job repairs every variant that did not
 * pass before it asks for a rewrite, and keeps the repaired text only when
 * the same gate scores it better (`auditPenalty`): a repair that cuts the
 * answer down below the floor, or leaves the opening naming the product, is
 * worse and is not kept.
 *
 * Nothing is ever added. Words are softened only where the softer form is
 * refused by nothing ("definitely worth testing" becomes "worth testing");
 * otherwise the sentence goes, and the next one loses a connector that
 * pointed at it ("But", "And", "So", "Also"), keeping its capital.
 */

const TELL_WORDS = /\b(truly|crucial|vital|pivotal|paramount|indispensable)\b/gi;
const TELL_GENUINELY = /\bgenuinely (?=(?:effective|useful|valuable|powerful|helpful|impactful|transformative|matters?|drives?|helps?)\b)/gi;

/** What a one-word tell becomes: a plain word where the sentence needs one, nothing where it does not. */
const TELL_SWAP: Record<string, string> = {
  truly: "",
  crucial: "important",
  vital: "important",
  pivotal: "important",
  paramount: "important",
  indispensable: "essential",
};

/**
 * Phrases a person also writes in a softer form the gate refuses nothing in.
 * Tried before a sentence is deleted, and kept only if the sentence then
 * passes `sentenceRefusal`.
 */
const SOFTEN: Array<[RegExp, string]> = [
  [/\bdefinitely worth\b/gi, "worth"],
  [/\b(?:highly|strongly) recommend\b/gi, "recommend"],
  [/\bi(?:'d| would) (?:highly |strongly |definitely )?recommend\b/gi, "I'd go with"],
  // A URL in a text that carries none: the Markdown link keeps its words,
  // a bare or bracketed URL goes.
  [/\[([^\]]+)\]\(https?:\/\/[^)\s]+\)/gi, "$1"],
  [/\s*\(https?:\/\/[^)\s]+\)/gi, ""],
  [/\s*https?:\/\/[^\s)>\]]+/gi, ""],
];

/** A sentence that opens on the one before it, which a deletion took away. */
const CONNECTOR = /^(?:but|and|so|also|plus|that said|which is why|that's why|this is why|because of that|on top of that|even so)\b,?\s+/i;

function capitaliseLike(text: string, upper: boolean): string {
  if (!text) return text;
  const first = text.charAt(0);
  return (upper ? first.toUpperCase() : first.toLowerCase()) + text.slice(1);
}

function normalise(text: string): string {
  return straightQuotes(text).replace(/\s+/g, " ").trim().toLowerCase();
}

function splitSentences(paragraph: string): string[] {
  return paragraph
    .split(/(?<=[.!?])\s+/)
    .map((sentence) => sentence.trim())
    .filter(Boolean);
}

/** One-word tells as plain words, and the spacing a deletion leaves behind. */
function tidy(text: string): string {
  return text
    .replace(TELL_GENUINELY, "")
    .replace(TELL_WORDS, (word) => {
      const swap = TELL_SWAP[word.toLowerCase()] ?? "";
      return swap && /^[A-Z]/.test(word) ? capitaliseLike(swap, true) : swap;
    })
    .replace(/[ \t]{2,}/g, " ")
    .replace(/\s+([.,!?;:])/g, "$1")
    .replace(/([.,!?;:])\1+/g, "$1")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * The body with every sentence that carries the refused "I use X for that"
 * mention deleted, and the one-word tells made plain. `names` are the
 * business's own names, so every form bound to them is caught, not only the
 * pasted ones. Paragraphs stay where they were. The first thing the draft
 * job does to every write, before it is judged.
 */
export function withoutMentions(body: string, names: string[]): string {
  let text = body;
  for (const sentence of splitSentences(body)) {
    if (campaignMention(sentence, names) !== null) text = text.replace(sentence, "");
  }
  return tidy(text);
}

/**
 * Lower is a draft closer to something a person can copy: blocked over
 * warning over passed, then one point per failed check and per warning that
 * is not advisory (the writer's style rules included), and a repeated fact
 * weighed like a warning.
 */
export function auditPenalty(audit: AuditResult): number {
  const counted = audit.checks.filter((check) => !isAdvisory(check));
  const fails = counted.filter((check) => check.status === "fail").length;
  const warns = counted.filter((check) => check.status === "warn").length;
  const base = audit.status === "passed" ? 0 : audit.status === "warning" ? 100 : 200;
  const repeats = audit.checks.filter(asksForOneRewrite).length;
  return base + fails * 10 + warns + repeats;
}

/** True when nothing a person would act on is left: a pass, and the writer's own notes followed. */
export function clean(audit: AuditResult): boolean {
  return audit.status === "passed" && audit.checks.every((check) => check.status === "pass" || isAdvisory(check));
}

export interface Repaired {
  /** The repaired draft: the body, the link (none where the variant carries none), the claims still in the text. */
  draft: DraftForAudit;
  audit: AuditResult;
  /** What was deleted or softened, quoted, for the rewrite to avoid. Empty when the draft is unchanged. */
  fixes: string[];
}

/** Quoted words in the checks that refuse a sentence wherever it is, as the gate printed them. */
function quotedRefusals(audit: AuditResult): string[] {
  const quotes: string[] = [];
  for (const check of audit.checks) {
    if (check.status === "pass" || isAdvisory(check)) continue;
    if (!["human_voice", "verifiable_claims", "follows_your_correction", "answers_first"].includes(check.id)) continue;
    for (const match of check.detail.matchAll(/"([^"]{4,})"/g)) {
      const quote = match[1].replace(/…$/, "").trim();
      // "the best…" is the gate naming a family of words, not quoting the text.
      if (quote.length >= 4 && quote !== "the best") quotes.push(quote);
    }
    for (const sentence of check.confirmable ?? []) quotes.push(sentence);
  }
  return quotes;
}

/** One round: the sentences and words the audit refuses, taken out or softened. */
function repairOnce(draft: DraftForAudit, audit: AuditResult, ctx: AuditContext): { body: string; claims: DraftForAudit["claims"]; fixes: string[] } {
  const names = [ctx.business.name, ...ctx.business.brandNames].filter(Boolean);
  const surface = ctx.thread.surface;
  const fixes: string[] = [];
  const failing = (id: string) => audit.checks.find((check) => check.id === id && check.status !== "pass");

  // An original post keeps its title line; the post under it is repaired.
  const split = isOriginalPost(draft.variant) ? splitOriginalPost(draft.body) : null;
  const source = split ? split.text : draft.body;

  const quotes = quotedRefusals(audit).map(normalise);
  const unverified = draft.claims.filter((claim) => claim.basis === "unverified").map((claim) => normalise(claim.text).slice(0, 60));

  const paragraphs = source.split(/\n{2,}/).map((paragraph) => paragraph.trim());
  // Whether the sentence before this one, in the same line, or anywhere
  // before the first one kept, was deleted: a connector then points at nothing.
  let first = true;
  let droppedLead = false;
  const kept: string[] = [];
  for (const paragraph of paragraphs) {
    // A paragraph of lines (a list) is repaired line by line; prose, sentence by sentence.
    const keptLines: string[] = [];
    for (const line of paragraph.split("\n")) {
      const sentencesKept: string[] = [];
      let droppedBefore = false;
      for (const original of splitSentences(line)) {
        let sentence = original;
        let refusal = sentenceRefusal(sentence, { names, variant: draft.variant, surface, first });
        if (refusal) {
          let softened = sentence;
          for (const [pattern, swap] of SOFTEN) softened = softened.replace(pattern, swap);
          softened = tidy(softened);
          if (softened !== sentence && softened.split(/\s+/).length >= 3 && !sentenceRefusal(softened, { names, variant: draft.variant, surface, first })) {
            fixes.push(`"${refusal}"`);
            sentence = softened;
            refusal = null;
          }
        }
        // A one-word tell made plain first ("is crucial" becomes "is
        // important"), so the check's quote of it no longer condemns the
        // sentence and the tells judged below no longer see it.
        sentence = tidy(sentence);
        const plain = normalise(sentence);
        const quoted = quotes.find((quote) => quote.length > 0 && plain.includes(quote));
        const claimed = unverified.find((claim) => claim.length > 0 && plain.includes(claim));
        if (refusal || quoted || claimed) {
          fixes.push(`"${refusal ?? quoted ?? claimed}"`);
          droppedBefore = true;
          if (first) droppedLead = true;
          continue;
        }
        const connector = sentence.match(CONNECTOR);
        if (connector && (droppedBefore || (first && droppedLead))) {
          sentence = capitaliseLike(sentence.slice(connector[0].length), /^[A-Z]/.test(sentence));
        }
        droppedBefore = false;
        first = false;
        sentencesKept.push(sentence);
      }
      if (sentencesKept.length) keptLines.push(sentencesKept.join(" "));
    }
    if (keptLines.length) kept.push(keptLines.join("\n"));
  }

  let text = kept.join("\n\n");

  // A model's tells, by the same rule the check uses, paragraph by paragraph
  // so an article keeps its shape.
  if (failing("human_voice")) {
    text = text
      .split(/\n{2,}/)
      .map((paragraph) => {
        const tells = tellsIn(paragraph, draft.variant);
        if (tells.length === 0) return paragraph;
        const cleaned = withoutTells(paragraph, draft.variant);
        if (cleaned !== paragraph.replace(/\s+/g, " ").trim()) fixes.push(...tells);
        return cleaned;
      })
      .filter(Boolean)
      .join("\n\n");
  }

  // Shouting and exclamation marks, the two things `not_spam` warns about that a keyboard fixes.
  const spam = failing("not_spam");
  if (spam && /Shouts in capitals/.test(spam.detail)) {
    text = text.replace(/\b[A-Z]{4,}\b/g, (word) => (["HTML", "JSON", "SEO", "AEO", "HTTP", "HTTPS"].includes(word) ? word : word.toLowerCase()));
  }
  if ((text.match(/!/g) ?? []).length > 2) {
    let seen = 0;
    text = text.replace(/!/g, () => (++seen === 1 ? "!" : "."));
  }

  // The writer's notes ask for lowercase: every sentence opens lowercase,
  // names and acronyms kept (the same reading `follows_your_notes` makes).
  if (failing("follows_your_notes") && /lowercase/i.test(failing("follows_your_notes")?.detail ?? "")) {
    text = text
      .split(/\n{2,}/)
      .map((paragraph) =>
        splitSentences(paragraph)
          .map((sentence) => {
            if (sentenceStart(sentence) !== "upper") return sentence;
            const at = sentence.search(/\p{L}/u);
            return at < 0 ? sentence : sentence.slice(0, at) + sentence.charAt(at).toLowerCase() + sentence.slice(at + 1);
          })
          .join(" ")
      )
      .join("\n\n");
    fixes.push("sentences that start with a capital");
  }

  text = tidy(text);

  // Over the platform's limit: whole sentences off the end, then words.
  const { maxChars, measure } = lengthLimit(draft.variant, surface);
  const body = () => (split ? `${split.title}\n\n${text}` : text);
  if (measure(body()) > maxChars) {
    let parts = text.split(/\n{2,}/).map(splitSentences);
    while (measure(body()) > maxChars && parts.flat().length > 1) {
      const last = parts[parts.length - 1];
      last.pop();
      if (last.length === 0) parts.pop();
      parts = parts.filter((p) => p.length > 0);
      text = parts.map((p) => p.join(" ")).join("\n\n");
    }
    if (measure(body()) > maxChars) {
      text = fitXLength(text, maxChars - (split ? split.title.length + 2 : 0));
      if (!/[.!?]$/.test(text)) text = `${text.replace(/[,;:\s]+$/, "")}.`;
    }
    fixes.push(`text over ${maxChars} characters`);
  }

  // The claims still in the text: an unverified one is gone with its sentence.
  const claims = draft.claims.filter((claim) => claim.basis !== "unverified" || !unverified.includes(normalise(claim.text).slice(0, 60)));
  return { body: body().trim(), claims, fixes: [...new Set(fixes)] };
}

/**
 * The draft with what the audit refuses taken out, judged again, up to three
 * rounds while each one scores better. Returns the original when no round
 * improved it. `audit` is the draft's verdict under `ctx`, as `auditDraft`
 * gave it. A variant that names the business (the article, the list entry)
 * keeps its name; a reply loses it, and any link it does not carry.
 */
export function repairDraft(draft: DraftForAudit, audit: AuditResult, ctx: AuditContext): Repaired {
  let best: Repaired = { draft, audit, fixes: [] };
  if (clean(audit) || draft.variant === "github_pr_proposal") return best;
  for (let round = 0; round < 3 && !clean(best.audit); round++) {
    const { body, claims, fixes } = repairOnce(best.draft, best.audit, ctx);
    if (!body || body === best.draft.body) break;
    const linkUrl = variantNamesBusiness(best.draft.variant) ? best.draft.linkUrl : null;
    const next: DraftForAudit = { ...best.draft, body, linkUrl, claims };
    const judged = auditDraft(next, ctx);
    if (auditPenalty(judged) >= auditPenalty(best.audit)) break;
    best = { draft: next, audit: judged, fixes: [...new Set([...best.fixes, ...fixes])] };
  }
  return best;
}
