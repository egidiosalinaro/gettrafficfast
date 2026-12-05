import Link from "next/link";
import { BrandMark } from "@/components/brand-mark";
import { HeaderAccount } from "@/components/landing/header-account";
import { SOURCE_CODE_URL } from "@/lib/site";

/**
 * The public pages' header. It reads nothing on the server: who is signed
 * in is asked in the browser (HeaderAccount), so the pages that use it can
 * be served from the CDN.
 */
export function LandingHeader() {
  return (
    <header className="w-full">
      <div className="w-full max-w-[1400px] mx-auto px-5 py-3 flex justify-between items-center">
        <Link href="/" className="flex items-center gap-2">
          {/* The mark in the text's colour, so it holds in both themes. */}
          <BrandMark className="h-8 w-8" />
          <span className="text-xl font-bold">GetTrafficFast</span>
        </Link>
        <nav className="hidden md:flex items-center gap-6 text-sm">
          <Link href="/#how" className="hover:opacity-70 transition">
            How it works
          </Link>
          {/* The pricing page, not the home page's section: every public page then links it. */}
          <Link href="/pricing" className="hover:opacity-70 transition">
            Pricing
          </Link>
          <Link href="/#faq" className="hover:opacity-70 transition">
            FAQ
          </Link>
          <Link href="/docs" className="hover:opacity-70 transition">
            Docs
          </Link>
          <a href={SOURCE_CODE_URL} className="hover:opacity-70 transition">
            GitHub
          </a>
        </nav>
        <HeaderAccount />
      </div>
    </header>
  );
}

