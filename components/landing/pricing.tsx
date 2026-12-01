import { Button } from "@/components/ui/button";
import Link from "next/link";
import { PlanCard } from "@/components/landing/plan-card";
import type { AnswerEngine } from "@/components/landing/engines";

export function Pricing({ engines }: { engines: readonly AnswerEngine[] }) {
  return (
    <section id="pricing" className="w-full max-w-[1200px] mx-auto px-5 py-20">
      <div className="text-center mb-16">
        <h2 className="text-4xl font-bold mb-4">One plan. Everything above, for one site.</h2>
        <p className="text-xl text-foreground/70 max-w-3xl mx-auto">
          Replies, articles and AI answer checks, instead of three tools.
        </p>
      </div>

      <div className="max-w-5xl mx-auto">
        <PlanCard
          engines={engines}
          action={
            <Button size="lg" className="w-full" asChild>
              <Link href="/pricing">Start the free trial</Link>
            </Button>
          }
        />
      </div>
    </section>
  );
}
