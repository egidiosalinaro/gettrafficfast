import { engineNames, notAskedEngines, type AnswerEngine } from "@/components/landing/engines";
import type { QuestionAnswer } from "@/lib/seo/json-ld";

/**
 * The home page's questions and answers, as data.
 *
 * The visible FAQ (components/landing/faq.tsx) renders these items and the
 * FAQPage JSON-LD (app/page.tsx) is built from the same items, so the
 * structured data cannot say a word the page does not: a search or answer
 * engine that compares the two finds the same text. An answer is a list of
 * segments, plain text or a link, so the markup can keep its links while the
 * JSON-LD reads the same words as plain text.
 */

export type FaqSegment = string | { text: string; href: string };

export interface FaqItem {
  id: string;
  question: string;
  answer: FaqSegment[];
}

export interface FaqContext {
  engines: readonly AnswerEngine[];
  operatorName: string;
  contactEmail: string;
}

export function faqItems({ engines, operatorName, contactEmail }: FaqContext): FaqItem[] {
  const asked = engineNames(engines);
  const engineLine = asked
    ? `Today, ${asked}${engines.length > 1 ? ", each with its own rate" : ""}.`
    : "None right now: no answer engine is switched on on this server, so no prompt is being asked.";
  return [
    {
      id: "results",
      question: "How fast will I see results?",
      answer: [
        "A reply can bring visits the day you post it. Articles take weeks to months to earn Google’s trust, and AI answers mostly quote what already ranks. Nobody can promise you a date. What GTF commits to is publishing every day and measuring honestly, including when the answer is “nothing yet”.",
      ],
    },
    {
      id: "posting",
      question: "Does it post for me?",
      answer: [
        "Articles, yes: they publish to your site on their day. Replies, no. You post them yourself, which keeps your accounts safe and your replies alive. The one exception is X, where a reply to a post X lets an app answer gets a Post on X button: one press, from the X account you connected. GTF never posts on its own.",
      ],
    },
    {
      id: "writing",
      question: "Is the writing good enough?",
      answer: [
        "Good enough to publish, not an industry specialist. Each article is planned against the current Google results and written from your business description and the facts you give it; the writer may not invent numbers, quotes, prices or features. Every article passes quality checks before it goes out: one that fails is repaired or skipped, never published broken. You can take any article off the calendar before its day, or regenerate it. Articles can’t be edited in the app yet.",
      ],
    },
    {
      id: "engines",
      question: "Which AI engines does it check?",
      answer: [
        `${engineLine} ${notAskedEngines(engines)} are not checked, so they are not reported. No engine offers “was I cited” as an API: every figure is a sample of your prompts, and a prompt that has not been run is “not measured”, never 0%.`,
      ],
    },
    {
      id: "destinations",
      question: "Where do articles go?",
      answer: [
        "WordPress, connected directly, or a signed webhook for Next.js, Astro or any stack that can accept a POST. Webflow and Shopify are not connected yet. You can also copy an article out by hand.",
      ],
    },
    {
      id: "agents",
      question: "Can I use it from Claude or ChatGPT?",
      answer: [
        "Yes, over MCP: every action in the app is also a tool. Same plan, same limits. The ",
        { text: "MCP docs", href: "/docs/mcp" },
        " show how to connect.",
      ],
    },
    {
      id: "who",
      question: "Who is behind this?",
      answer: [
        `${operatorName ? `One person, ${operatorName}, who builds it` : "The maintainer, who builds it"} and answers the support email, `,
        { text: contactEmail, href: `mailto:${contactEmail}` },
        ". The code is open source, and this site’s blog is written by the same pipeline you would be paying for.",
      ],
    },
  ];
}

/** An answer's words as plain text, the way the page reads without its links. */
export function answerText(answer: readonly FaqSegment[]): string {
  return answer.map((segment) => (typeof segment === "string" ? segment : segment.text)).join("");
}

/** The items as question and answer pairs, for the FAQPage JSON-LD. */
export function faqPairs(items: readonly FaqItem[]): QuestionAnswer[] {
  return items.map((item) => ({ question: item.question, answer: answerText(item.answer) }));
}
