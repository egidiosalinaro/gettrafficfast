import { SUPPORTED_CONTENT_LANGUAGES } from "@/lib/content-language";
import { engineNames, type AnswerEngine } from "@/components/landing/engines";

const languages = (() => {
  const names = SUPPORTED_CONTENT_LANGUAGES.map((language) => language.label);
  return `${names.slice(0, -1).join(", ")} or ${names[names.length - 1]}`;
})();

function aiAnswersBody(engines: readonly AnswerEngine[]): string {
  const ask =
    engines.length > 0
      ? `GTF asks ${engineNames(engines)} and records whether you were cited, which sources each used and which competitors it named.${engines.length > 1 ? " One rate per engine, never averaged." : ""}`
      : "No answer engine is switched on on this server yet, so every prompt reads “not measured” until one is.";
  return `Write the questions a buyer would ask an assistant, or import them from your keywords. ${ask} The sources that beat you become threads in Replies and topics for your calendar, so a lost prompt turns into tomorrow’s work.`;
}

/**
 * What the product does, as the three ways a business gets found. The order
 * is the order the value arrives: a reply can bring a visit the day it is
 * posted, articles compound over weeks, AI answers mostly quote what ranks.
 */
export function Pillars({ engines }: { engines: readonly AnswerEngine[] }) {
  const pillars = [
    {
      label: "Replies",
      title: "Be the useful answer in the thread",
      body: "Every day GTF finds public conversations about your topic on Reddit, X, LinkedIn, Hacker News, Quora, GitHub, Indie Hackers and DEV, and drafts a reply in your voice. No product name, no link: just the answer, which is what survives moderation. On Reddit it also drafts an original post, because new profiles get their replies removed.",
      note: "You post it yourself, so no account gets banned for automation. On X, one press posts it from your account, where X allows it.",
    },
    {
      label: "SEO",
      title: "An article a day that keeps getting better",
      body: `GTF reads your site, builds the keyword plan, studies what ranks on Google today and writes 900 to 1,500 words for your business, in ${languages}, with images in the style you pick and a YouTube video when one fits. Internal links go only where the words match. Every article passes quality checks before it reaches WordPress or your webhook.`,
      note: "Then it keeps working: articles that slip are rewritten, pages stuck on page 2 or 3 get a sharper title and links from your best pages, and Search Console shows what Google counted.",
    },
    {
      label: "AI answers",
      title: "Know when you are cited, and who is cited instead",
      body: aiAnswersBody(engines),
      note: "A sample of the prompts you chose, not every answer an engine gives: no engine offers “was I cited” as an API.",
    },
  ];

  return (
    <section id="how" className="w-full max-w-[1200px] mx-auto px-5 py-20">
      <div className="text-center mb-16">
        <h2 className="text-4xl font-bold mb-4">Three ways people find you. One product does all three.</h2>
      </div>
      <div className="grid md:grid-cols-3 gap-6">
        {pillars.map((pillar) => (
          <div key={pillar.label} className="rounded-lg border bg-card p-6 flex flex-col">
            <p className="text-sm font-medium text-muted-foreground mb-2">{pillar.label}</p>
            <h3 className="text-2xl font-semibold mb-3">{pillar.title}</h3>
            <p className="text-sm text-foreground/70 mb-4">{pillar.body}</p>
            <p className="text-sm text-foreground/70 mt-auto border-t pt-4">{pillar.note}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
