"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import { CONTACT_EMAIL, OPERATOR_NAME } from "@/lib/site";
import { engineNames, notAskedEngines, type AnswerEngine } from "@/components/landing/engines";

export function FAQ({ engines }: { engines: readonly AnswerEngine[] }) {
  const asked = engineNames(engines);
  return (
    <section id="faq" className="w-full max-w-[1200px] mx-auto px-5 py-20">
      <div className="text-center mb-16">
        <h2 className="text-4xl font-bold mb-4">Questions worth asking first</h2>
      </div>

      <div className="max-w-3xl mx-auto">
        <Accordion type="single" collapsible className="w-full">
          <AccordionItem value="results">
            <AccordionTrigger>How fast will I see results?</AccordionTrigger>
            <AccordionContent>
              A reply can bring visits the day you post it. Articles take weeks
              to months to earn Google&rsquo;s trust, and AI answers mostly
              quote what already ranks. Nobody can promise you a date. What GTF
              commits to is publishing every day and measuring honestly,
              including when the answer is &ldquo;nothing yet&rdquo;.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="posting">
            <AccordionTrigger>Does it post for me?</AccordionTrigger>
            <AccordionContent>
              Articles, yes: they publish to your site on their day. Replies,
              no. You post them yourself, which keeps your accounts safe and
              your replies alive. The one exception is X, where a reply to a
              post X lets an app answer gets a Post on X button: one press, from
              the X account you connected. GTF never posts on its own.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="writing">
            <AccordionTrigger>Is the writing good enough?</AccordionTrigger>
            <AccordionContent>
              Good enough to publish, not an industry specialist. Each article
              is planned against the current Google results and written from
              your business description and the facts you give it; the writer
              may not invent numbers, quotes, prices or features. Every article
              passes quality checks before it goes out: one that fails is
              repaired or skipped, never published broken. You can take any
              article off the calendar before its day, or regenerate it.
              Articles can&rsquo;t be edited in the app yet.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="engines">
            <AccordionTrigger>Which AI engines does it check?</AccordionTrigger>
            <AccordionContent>
              {asked
                ? `Today, ${asked}${engines.length > 1 ? ", each with its own rate" : ""}.`
                : "None right now: no answer engine is switched on on this server, so no prompt is being asked."}{" "}
              {notAskedEngines(engines)} are not checked, so they are not
              reported. No engine offers &ldquo;was I cited&rdquo; as an API:
              every figure
              is a sample of your prompts, and a prompt that has not been run
              is &ldquo;not measured&rdquo;, never 0%.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="destinations">
            <AccordionTrigger>Where do articles go?</AccordionTrigger>
            <AccordionContent>
              WordPress, connected directly, or a signed webhook for Next.js,
              Astro or any stack that can accept a POST. Webflow and Shopify
              are not connected yet. You can also copy an article out by hand.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="agents">
            <AccordionTrigger>Can I use it from Claude or ChatGPT?</AccordionTrigger>
            <AccordionContent>
              Yes, over MCP: every action in the app is also a tool. Same plan,
              same limits. The <a className="underline underline-offset-4" href="/docs/mcp">MCP docs</a>{" "}
              show how to connect.
            </AccordionContent>
          </AccordionItem>

          <AccordionItem value="who">
            <AccordionTrigger>Who is behind this?</AccordionTrigger>
            <AccordionContent>
              {OPERATOR_NAME ? `One person, ${OPERATOR_NAME}, who builds it` : "The maintainer, who builds it"} and answers the support email,{" "}
              <a
                className="underline underline-offset-4"
                href={`mailto:${CONTACT_EMAIL}`}
              >
                {CONTACT_EMAIL}
              </a>
              . The code is open source, and this site&rsquo;s blog is written
              by the same pipeline you would be paying for.
            </AccordionContent>
          </AccordionItem>
        </Accordion>
      </div>
    </section>
  );
}
