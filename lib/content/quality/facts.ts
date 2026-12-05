import { parse } from "node-html-parser";
import { collapseWhitespace } from "../text";
import { figuresIn, numberClaims, type GateContext } from "./claims";

/**
 * The fact gate (2026-12-05): what an article may say the business offers,
 * and which companies it may name.
 *
 * It exists because of a regenerated "reviews" article that told readers a
 * business had SMS and web push live (it has neither) and named companies
 * with names close to the business's that were in nothing the writer was
 * given. The number gates (claims.ts) read figures only; these two read
 * words:
 *
 *  - `unsupportedOfferings`: a sentence that says the business (its name, or
 *    "we offer", "our platform supports") has a channel, feature,
 *    integration, price or rating that is in none of its own sources: Facts
 *    for articles, About you, the business profile. The research is not a
 *    source for what the business offers: a search result about another
 *    company says nothing about this one.
 *  - `unknownCompanies`: a company or product named in the article that
 *    appears in no source the writer was given (the facts, the profile, the
 *    research, the keyword). Two shapes are read, because they can be read
 *    without a model: a name close to the business's own ("Mailbrooke" for a
 *    business called Mailbrook), and a brand-shaped name (internal capitals
 *    like "MailHarbor", or followed by Inc, Ltd, Labs…). A plain
 *    capitalised word is not read: "Paris" or "Black Friday" would hold
 *    every article. The audit (lib/agents/aeo.ts) is told the wider rule.
 *
 * Detectors only, pure: they read and report. A negated sentence ("does not
 * offer SMS") is not a claim.
 */

/** A claim about the business that its own sources do not support. */
export interface OfferingClaim {
  /** What it claims, as the gate names it ("SMS", "an integration with Foo", "the price 49"). */
  claim: string;
  sentence: string;
}

/** A company or product named that nothing the writer was given names. */
export interface UnknownName {
  name: string;
  /** "lookalike": close to the business's own name; "brand": brand-shaped. */
  kind: "lookalike" | "brand";
  sentence: string;
}

function squash(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * Whether a source text names `name`: as the same words ("Post Harbor"), or
 * as one, two or three of its words run together ("PostHarbor",
 * "postharbor.com"). Word-bounded, so "Mailbrook sends" does not name
 * "Mailbrooks".
 */
export function namedIn(sources: string, name: string): boolean {
  const words = sources.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  const wanted = name.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);
  if (wanted.length === 0) return true;
  const spaced = ` ${words.join(" ")} `;
  if (spaced.includes(` ${wanted.join(" ")} `)) return true;
  const target = wanted.join("");
  for (let i = 0; i < words.length; i++) {
    if (words[i] === target) return true;
    if (words[i + 1] !== undefined && words[i] + words[i + 1] === target) return true;
    if (words[i + 2] !== undefined && words[i] + words[i + 1] + words[i + 2] === target) return true;
  }
  return false;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function prose(bodyHtml: string): string {
  const root = parse(bodyHtml, { comment: false });
  for (const el of root.querySelectorAll("pre, code")) el.remove();
  // Block boundaries end a sentence, so a heading does not run into its paragraph.
  const text = root.toString().replace(/<\/(p|h[1-6]|li|tr|td|th|blockquote|table|ul|ol)>/gi, ".\n");
  return parse(text).text;
}

/** The article's sentences, whitespace collapsed. */
export function sentencesOf(bodyHtml: string): string[] {
  return prose(bodyHtml)
    .split(/(?<=[.!?])\s+|\n+/)
    .map((sentence) => collapseWhitespace(sentence).replace(/^[.\s]+/, ""))
    .filter((sentence) => sentence.length > 2);
}

// ── What the business offers ────────────────────────────────────────────────

/**
 * Channels, features and terms a business either has or does not. Each
 * group is one thing under its usual names: a source that says "text
 * messages" supports an article that says "SMS".
 */
export const OFFERINGS: ReadonlyArray<{ label: string; aliases: readonly string[] }> = [
  { label: "SMS", aliases: ["sms", "text message", "text messages", "texting", "mms", "messaggi di testo"] },
  { label: "web push", aliases: ["web push", "push notification", "push notifications", "browser notification", "browser notifications", "browser push", "notifiche push"] },
  { label: "WhatsApp", aliases: ["whatsapp"] },
  { label: "live chat", aliases: ["live chat", "chat dal vivo"] },
  { label: "a chatbot", aliases: ["chatbot", "chat bot", "chatbots"] },
  { label: "a mobile app", aliases: ["mobile app", "ios app", "android app", "iphone app", "app mobile"] },
  { label: "an API", aliases: ["api", "rest api", "public api"] },
  { label: "webhooks", aliases: ["webhook", "webhooks"] },
  { label: "a free trial", aliases: ["free trial", "prova gratuita"] },
  { label: "a free plan", aliases: ["free plan", "free tier", "free forever", "piano gratuito"] },
  { label: "a money-back guarantee", aliases: ["money-back guarantee", "money back guarantee", "refund guarantee"] },
  { label: "24/7 support", aliases: ["24/7", "round-the-clock support", "around the clock support"] },
  { label: "phone support", aliases: ["phone support", "supporto telefonico"] },
  { label: "white label", aliases: ["white-label", "white label"] },
  { label: "single sign-on", aliases: ["single sign-on", "sso"] },
  { label: "GDPR compliance", aliases: ["gdpr"] },
  { label: "HIPAA compliance", aliases: ["hipaa"] },
  { label: "SOC 2", aliases: ["soc 2", "soc2"] },
];

/** "we offer", "our platform supports", "ti permette": a sentence where the business speaks about what it has. */
const FIRST_PERSON_OFFER =
  /\b(?:we|our (?:platform|app|tool|product|software|service|team|plans?)|noi|la nostra piattaforma)\s+(?:now\s+|also\s+|already\s+)?(?:offer|offers|support|supports|provide|provides|include|includes|integrate|integrates|send|sends|let you|lets you|come with|comes with|have|has|feature|features|give you|offriamo|supportiamo|includiamo|integriamo)\b/i;

const NEGATION =
  /\b(?:not|no|never|none|neither|nor|doesn't|does not|don't|do not|isn't|is not|aren't|without|lacks?|cannot|can't|won't|non|nessun[oa]?|senza)\b|n't\b/i;

/** "integrates with Foo", "an integration with Foo Bar", "connects to Foo". */
const INTEGRATION = /\b(?:integrat(?:es|ion|ions|e)|connects?|syncs?|si integra)\s+(?:directly\s+|natively\s+)?(?:with|to|into|con)\s+((?:[A-Z][\w.&+-]*)(?:\s+[A-Z][\w.&+-]*){0,2})/g;

function aliasIn(text: string, alias: string): boolean {
  return new RegExp(`(?:^|[^a-z0-9])${escapeRegex(alias)}(?:$|[^a-z0-9])`, "i").test(text);
}

/** The business's own sources: what may say what it offers. */
function businessSources(context: GateContext): string {
  return [context.facts, context.privateFacts, context.profile, context.businessName].filter(Boolean).join("\n");
}

/** True when the sentence is the business speaking about itself, or about the business by name. */
function aboutBusiness(sentence: string, name: string): boolean {
  if (name.length >= 3 && new RegExp(`(?:^|[^a-z0-9])${escapeRegex(name)}(?:$|[^a-z0-9])`, "i").test(sentence)) return true;
  return FIRST_PERSON_OFFER.test(sentence);
}

/**
 * The sentences that say the business has something its own sources do not
 * mention: an offering from `OFFERINGS`, an integration with a named
 * product, or a price, percentage or rating. Runs only when the caller
 * passes the business's sources (`facts` defined, an empty string counting:
 * "the business told us nothing" is an answer) and a business name.
 */
export function unsupportedOfferings(bodyHtml: string, context: GateContext): OfferingClaim[] {
  const name = (context.businessName ?? "").trim();
  if (context.facts === undefined || !name) return [];
  const sources = businessSources(context);
  const ownFigures = figuresIn(sources);
  const claims: OfferingClaim[] = [];
  const seen = new Set<string>();
  const add = (claim: string, sentence: string) => {
    const key = claim.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    claims.push({ claim, sentence: sentence.slice(0, 220) });
  };

  for (const sentence of sentencesOf(bodyHtml)) {
    if (!aboutBusiness(sentence, name) || NEGATION.test(sentence)) continue;
    for (const offering of OFFERINGS) {
      if (!offering.aliases.some((alias) => aliasIn(sentence, alias))) continue;
      if (offering.aliases.some((alias) => aliasIn(sources, alias))) continue;
      add(offering.label, sentence);
    }
    for (const match of sentence.matchAll(INTEGRATION)) {
      const target = match[1].replace(/[.,;:]+$/, "").trim();
      if (!target || squash(target) === squash(name) || namedIn(sources, target)) continue;
      add(`an integration with ${target}`, sentence);
    }
    for (const claim of numberClaims(sentence)) {
      if (claim.kind === "estimate" || ownFigures.has(claim.value)) continue;
      add(`the ${claim.kind} ${claim.value}`, sentence);
    }
  }
  return claims;
}

// ── Who the article names ───────────────────────────────────────────────────

/**
 * Names an article may use without a source: platforms so common that an
 * article about publishing, search or selling online names them in passing
 * (Google, WordPress, ChatGPT). A competitor of the business is never here.
 */
export const COMMON_NAMES: ReadonlySet<string> = new Set(
  [
    "Google", "GoogleBot", "YouTube", "WordPress", "WooCommerce", "LinkedIn", "TikTok", "PayPal", "ChatGPT", "OpenAI",
    "GitHub", "GitLab", "JavaScript", "TypeScript", "PowerPoint", "OneDrive", "SharePoint", "WhatsApp", "iPhone", "iPad",
    "MacBook", "PlayStation", "DeepMind", "PageSpeed", "SearchConsole", "BigQuery", "PostgreSQL", "MySQL", "NoSQL",
    "GraphQL", "OAuth", "FedEx", "AdSense", "AdWords", "DoubleClick", "SoundCloud", "LibreOffice", "OpenStreetMap",
    // Common nouns written in camel case, not companies.
    "DevOps", "FinTech", "EdTech", "MarTech", "AdTech", "PropTech", "HealthTech", "InsurTech", "RegTech", "MacOS", "TypeForm",
  ].map((name) => name.toLowerCase())
);

/** Internal capitals: "MailHarbor", "PushPilot". Not "McDonald" or "MacBook"-style prefixes alone. */
const BRAND_SHAPE = /^[A-Z][a-z]+(?:[A-Z][a-z0-9]*)+$/;
const COMPANY_SUFFIX = /\b((?:[A-Z][\w&.-]*\s+){0,2}[A-Z][\w&.-]*)\s+(?:Inc|Ltd|LLC|GmbH|S\.?p\.?A|S\.?r\.?l|Labs|Technologies|Software|Corp|Corporation)\b/g;

/** Levenshtein distance, small strings only. */
export function editDistance(a: string, b: string): number {
  const row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let previous = row[0];
    row[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const current = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, previous + (a[i - 1] === b[j - 1] ? 0 : 1));
      previous = current;
    }
  }
  return row[b.length];
}

/** Everything a name may come from: the business's sources, the research, the keyword. */
function writerSources(context: GateContext, keyword: string): string {
  return [context.facts, context.privateFacts, context.profile, context.evidence, context.businessName, context.websiteUrl, keyword]
    .filter(Boolean)
    .join("\n");
}

/** A word close to the business's own name that is not it: "Mailbrooke" for Mailbrook. */
function isLookalike(word: string, name: string): boolean {
  const w = squash(word);
  const n = squash(name);
  if (n.length < 5 || w.length < 4 || w === n) return false;
  if (w.startsWith(n) && w.length - n.length <= 4) return true;
  if (Math.abs(w.length - n.length) > 2) return false;
  return editDistance(w, n) <= (n.length >= 7 ? 2 : 1);
}

/**
 * Companies and products the article names that appear in no source the
 * writer was given. Runs only when the caller passes the business's
 * sources (`facts` defined) or the research (`evidence` defined).
 */
export function unknownCompanies(bodyHtml: string, context: GateContext, keyword = ""): UnknownName[] {
  if (context.facts === undefined && context.evidence === undefined) return [];
  const name = (context.businessName ?? "").trim();
  const sources = writerSources(context, keyword || context.keyword || "");
  // A brand is never written in lower case: a word the article also writes
  // in lower case ("Gardening" opening a sentence, "gardening" elsewhere) is
  // a common word, not a name.
  const lowerWords = new Set(prose(bodyHtml).match(/\b[a-z][a-z0-9]*\b/g) ?? []);
  const found: UnknownName[] = [];
  const seen = new Set<string>();
  const add = (word: string, kind: UnknownName["kind"], sentence: string) => {
    const key = squash(word);
    if (!key || seen.has(key) || COMMON_NAMES.has(key) || namedIn(sources, word)) return;
    seen.add(key);
    found.push({ name: word, kind, sentence: sentence.slice(0, 220) });
  };

  for (const sentence of sentencesOf(bodyHtml)) {
    for (const raw of sentence.split(/[\s/,;:()"“”]+/)) {
      const word = raw.replace(/(?:'s|’s)$/i, "").replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, "");
      if (!/^[A-Z]/.test(word) || word.length < 5 || lowerWords.has(word.toLowerCase())) continue;
      if (name && isLookalike(word, name)) add(word, "lookalike", sentence);
      else if (BRAND_SHAPE.test(word) && !/^Ma?c[A-Z]/.test(word)) add(word, "brand", sentence);
    }
    for (const match of sentence.matchAll(COMPANY_SUFFIX)) {
      const company = match[1].trim();
      if (name && squash(company) === squash(name)) continue;
      add(company, "brand", sentence);
    }
  }
  return found;
}
