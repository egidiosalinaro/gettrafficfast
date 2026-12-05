"use client";

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion";
import type { FaqItem } from "@/components/landing/faq-items";

/**
 * The home page's FAQ. The items come from the page (faqItems,
 * components/landing/faq-items.ts), which builds the FAQPage JSON-LD from the
 * same list, so the two say the same words.
 *
 * Every answer is in the HTML, closed ones included (`forceMount`, hidden
 * until opened): a crawler reads the answers the JSON-LD states without
 * clicking. Radix would otherwise render a closed answer as nothing.
 */
export function FAQ({ items }: { items: readonly FaqItem[] }) {
  return (
    <section id="faq" className="w-full max-w-[1200px] mx-auto px-5 py-20">
      <div className="text-center mb-16">
        <h2 className="text-4xl font-bold mb-4">Questions worth asking first</h2>
      </div>

      <div className="max-w-3xl mx-auto">
        <Accordion type="single" collapsible className="w-full">
          {items.map((item) => (
            <AccordionItem key={item.id} value={item.id}>
              <AccordionTrigger>{item.question}</AccordionTrigger>
              <AccordionContent forceMount data-faq-answer={item.id}>
                {item.answer.map((segment, index) =>
                  typeof segment === "string" ? (
                    segment
                  ) : (
                    <a key={index} className="underline underline-offset-4" href={segment.href}>
                      {segment.text}
                    </a>
                  )
                )}
              </AccordionContent>
            </AccordionItem>
          ))}
        </Accordion>
      </div>
    </section>
  );
}
