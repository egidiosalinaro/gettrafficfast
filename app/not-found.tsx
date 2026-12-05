import type { Metadata } from "next";
import Link from "next/link";
import { LandingHeader } from "@/components/landing/header";
import { LandingFooter } from "@/components/landing/footer";

/**
 * The 404 page: a path that does not exist, a post that is not published,
 * a blog page past the last. Since 2026-12-05 a signed-out visitor reaches
 * it for any unknown path instead of being redirected to sign-up
 * (lib/public-paths.ts); the signed-in product still asks for a sign-in.
 */
export const metadata: Metadata = {
  title: "Page not found - GetTrafficFast",
  robots: { index: false },
};

export default function NotFound() {
  return (
    <div className="min-h-screen flex flex-col">
      <LandingHeader />
      <main className="flex-1">
        <div className="w-full max-w-[760px] mx-auto px-5 py-20">
          <h1 className="text-4xl font-bold mb-4">Page not found</h1>
          <p className="text-muted-foreground mb-6">There is no page at this address.</p>
          <ul className="space-y-2">
            <li>
              <Link href="/" className="underline underline-offset-4 hover:opacity-70">
                The home page
              </Link>
            </li>
            <li>
              <Link href="/blog" className="underline underline-offset-4 hover:opacity-70">
                The blog
              </Link>
            </li>
            <li>
              <Link href="/docs" className="underline underline-offset-4 hover:opacity-70">
                The docs
              </Link>
            </li>
          </ul>
        </div>
      </main>
      <LandingFooter />
    </div>
  );
}
