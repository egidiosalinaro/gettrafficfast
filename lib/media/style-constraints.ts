import { abstractVocabularyIn, writtenSurfacesIn } from "./scene-check";
import type { ImageStyle } from "./settings";

/**
 * What the business's own words about the look of its images forbid and ask
 * for, read in code so that a scene that breaks them is refused before a
 * render is paid for.
 *
 * The case (2026-12-06): a site with a custom style that said "no people, no
 * office stock scenes" got a featured image of two people at a wooden desk
 * with a closed laptop. The style directive was in the render prompt, after
 * the scene; the image-brief agent that wrote the scene had never been told
 * the style, and its own prompt suggested "two colleagues reviewing a
 * printed draft at a desk" for a digital business. The model drew the scene.
 * Telling the agent the style is the first half of the fix; this is the
 * half that does not depend on being obeyed.
 *
 * Two readings, both deterministic:
 *
 *  - **forbidden**: every clause that starts with a negative ("no people",
 *    "without desks", "avoid offices", "never hands") becomes a rule the
 *    scene is checked against. Known concepts (people, offices, stock
 *    scenes, devices) are matched with their everyday words ("colleagues",
 *    "a merchant", "a desk"); anything else is matched by the clause's own
 *    nouns. Text and logos are not repeated here: the scene check refuses
 *    them for every style.
 *  - **allowed**: what the rest of a custom style asks for. A style that
 *    asks for "abstract product-UI motifs, charts, nodes" lifts those labels
 *    of the scene check (lib/media/scene-check.ts) for its own scenes; it
 *    never lifts "text": nothing legible is drawn, whatever the style says.
 *
 * Only a custom style has words to read. A preset has none: it forbids
 * nothing beyond the scene check and allows nothing more.
 */

export interface StyleRule {
  /** What the style forbids, in its own words where we have them ("people"). */
  label: string;
  pattern: RegExp;
}

export interface StyleConstraints {
  forbidden: StyleRule[];
  /** Scene-check labels the style itself asks for, lifted for its scenes. */
  allowed: string[];
}

export const NO_STYLE_CONSTRAINTS: StyleConstraints = { forbidden: [], allowed: [] };

function words(source: string): RegExp {
  return new RegExp(`\\b(?:${source})\\b`, "i");
}

interface Concept {
  label: string;
  /** Words in the style's clause that name the concept. */
  trigger: RegExp;
  /** Words in a scene that put it in the frame. */
  scene: RegExp;
}

const CONCEPTS: Concept[] = [
  {
    label: "people",
    trigger: words(
      "people|persons?|humans?|faces?|figures?|characters?|portraits?|man|men|woman|women|staff|teams?|workers?|employees?|hands?"
    ),
    scene: words(
      [
        "people|persons?|man|men|woman|women|guys?|lady|ladies|boy|girl|child(?:ren)?|kids?|couple|family|crowd",
        "colleagues?|co-?workers?|teams?|teammates?|staff|employees?|workers?|managers?|founders?|entrepreneurs?|freelancers?",
        "owners?|merchants?|sellers?|shopkeepers?|customers?|clients?|shoppers?|buyers?|users?|visitors?|marketers?|writers?|designers?|developers?",
        "someone|somebody|he|she|his|her|him",
        "hands?|fingers?|faces?|portraits?|smiling|sits|sitting|seated|leans?|leaning",
      ].join("|")
    ),
  },
  {
    label: "office scenes",
    trigger: words("offices?|desks?|workspaces?|workplaces?|cubicles?|meeting rooms?|corporate|boardrooms?"),
    scene: words(
      "offices?|home office|desks?|workspaces?|workplaces?|workstations?|cubicles?|meeting rooms?|conference (?:rooms?|tables?)|boardrooms?|co-?working"
    ),
  },
  {
    label: "stock scenes",
    trigger: words("stock"),
    scene: words(
      "handshakes?|shaking hands|high[- ]fiv\\w*|thumbs[- ]up|team meetings?|colleagues?|smiling at (?:the )?camera|brainstorm\\w*|wooden desks?"
    ),
  },
  {
    label: "devices",
    trigger: words("laptops?|computers?|phones?|smartphones?|tablets?|devices?|gadgets?"),
    scene: words("laptops?|computers?|phones?|smartphones?|tablets?|devices?|gadgets?|keyboards?|monitors?"),
  },
];

/** Concepts every style already refuses through the scene check. */
const ALWAYS_REFUSED = words(
  "text|texts|words?|letters?|lettering|typography|fonts?|logos?|watermarks?|numbers?|captions?|labels?|writing"
);

/** Words that say nothing about what is in the frame. */
const GENERIC = new Set(
  (
    "a an the any of in on at with or and nor no not never without avoid exclude show shows include use using " +
    "scene scenes image images photo photos picture pictures shot shots style styles look looks element elements " +
    "thing things stuff kind kinds type types generic cheesy cliche cliches real realistic visible background " +
    "backgrounds foreground please do don't dont ever at all too much many more other"
  ).split(" ")
);

const NEGATIVE_LEAD =
  /^(?:and\s+|but\s+|also\s+)?(?:no|without|never|avoid(?:ing)?|exclude|excluding|don'?t (?:show|use|include|draw)|do not (?:show|use|include|draw))\s+(.+)$/i;

/** The clauses of a style's text: sentences, then their comma or semicolon parts. */
function clausesOf(text: string): string[] {
  return text
    .split(/[.;:!?\n]+|,\s*/)
    .map((clause) => clause.trim())
    .filter(Boolean);
}

function escape(word: string): string {
  return word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** "bicycles" → "bicycle", "bakeries" → "bakery", "boxes" → "box". */
function singular(word: string): string {
  if (word.endsWith("ies") && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:ss|x|ch|sh)es$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

/** A noun and its plural, as a pattern. */
function nounPattern(noun: string): string {
  if (noun.endsWith("y")) return `${escape(noun.slice(0, -1))}(?:y|ies)`;
  return `${escape(noun)}(?:s|es)?`;
}

/** The rules one negative phrase sets ("people", "office stock scenes", "cars or bikes"). */
function rulesOf(phrase: string): StyleRule[] {
  const rules: StyleRule[] = [];
  const parts = phrase.split(/\s+(?:and|or|nor)\s+|\s*\/\s*|\s*&\s*/i).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const known = CONCEPTS.filter((concept) => concept.trigger.test(part));
    for (const concept of known) rules.push({ label: concept.label, pattern: concept.scene });
    if (known.length > 0 || ALWAYS_REFUSED.test(part)) continue;
    // Anything else is matched by its own nouns: "no cars" refuses "car".
    const nouns = part
      .toLowerCase()
      .split(/[^a-z0-9-]+/)
      .filter((word) => word.length >= 3 && !GENERIC.has(word))
      .map(singular)
      .filter((word) => word.length >= 3);
    if (nouns.length === 0) continue;
    rules.push({
      label: part.toLowerCase(),
      pattern: new RegExp(`\\b(?:${nouns.map(nounPattern).join("|")})\\b`, "i"),
    });
  }
  return rules;
}

/**
 * What a style forbids and asks for. Only a custom style with written
 * instructions has any: a preset is applied by its fixed directive.
 */
export function styleConstraintsOf(settings: {
  style: ImageStyle | string;
  styleInstructions?: string | null;
}): StyleConstraints {
  const text = settings.style === "custom" ? (settings.styleInstructions ?? "").trim() : "";
  if (!text) return NO_STYLE_CONSTRAINTS;

  const forbidden: StyleRule[] = [];
  const positive: string[] = [];
  for (const clause of clausesOf(text)) {
    const negative = clause.match(NEGATIVE_LEAD);
    if (negative) forbidden.push(...rulesOf(negative[1]));
    else positive.push(clause);
  }
  const seen = new Set<string>();
  const unique = forbidden.filter((rule) => (seen.has(rule.label) ? false : (seen.add(rule.label), true)));

  const asked = positive.join(". ");
  const allowed = [...new Set([...abstractVocabularyIn(asked), ...writtenSurfacesIn(asked)])].filter(
    (label) => label !== "text"
  );
  return { forbidden: unique, allowed };
}

/** The label the agent is told when its scene breaks the style. */
export function styleProblemLabel(rule: StyleRule, found: string): string {
  return `the image style forbids ${rule.label} ("${found}")`;
}

/**
 * Every way this scene breaks the style's explicit "no X" rules, as labels
 * for the agent; empty when it breaks none.
 */
export function styleProblems(scene: string, constraints: StyleConstraints): string[] {
  const problems: string[] = [];
  for (const rule of constraints.forbidden) {
    const match = scene.match(rule.pattern);
    if (match) problems.push(styleProblemLabel(rule, match[0]));
  }
  return problems;
}

/** Whether a style forbids a concept by its label ("people", "office scenes"). */
export function styleForbids(constraints: StyleConstraints, label: string): boolean {
  return constraints.forbidden.some((rule) => rule.label === label);
}
