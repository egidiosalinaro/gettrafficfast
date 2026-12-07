import Link from "next/link";
import {
  CONTACT_EMAIL,
  SITE_HOST,
  SITE_NAME,
  SOCIAL_LINKEDIN_URL,
  SOCIAL_X_URL,
  SOURCE_CODE_URL,
} from "@/lib/site";
import { LEGAL_OPERATOR, vatNumberLine } from "@/lib/legal";
import { analyticsWebsiteId } from "@/lib/cookie-consent";
import { CookieSettingsButton } from "@/components/cookie-consent";

export function LandingFooter() {
  return (
    <footer className="w-full border-t bg-card">
      <div className="w-full max-w-[1400px] mx-auto px-5 py-12">
        <div className="grid md:grid-cols-4 gap-8 mb-8">
          <div>
            <Link href="/" className="text-xl font-bold mb-4 inline-block">
              GetTrafficFast
            </Link>
            <p className="text-sm text-muted-foreground">
              Get found on Google, in AI answers, and in the threads where
              people ask. Open source, run for you.
            </p>
          </div>
          <div>
            <h4 className="font-semibold mb-4">Product</h4>
            <ul className="space-y-2 text-sm">
              <li>
                <Link href="/auth/sign-up" className="text-muted-foreground hover:text-foreground">
                  Sign In
                </Link>
              </li>
              <li>
                <Link href="/pricing" className="text-muted-foreground hover:text-foreground">
                  Pricing
                </Link>
              </li>
              <li>
                <Link href="/#examples" className="text-muted-foreground hover:text-foreground">
                  Examples
                </Link>
              </li>
              <li>
                <Link href="/docs" className="text-muted-foreground hover:text-foreground">
                  Docs
                </Link>
              </li>
              <li>
                <a href={SOURCE_CODE_URL} className="text-muted-foreground hover:text-foreground">
                  Source code
                </a>
              </li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold mb-4">Company</h4>
            <ul className="space-y-2 text-sm">
              <li>
                <Link href="/about" className="text-muted-foreground hover:text-foreground">
                  About
                </Link>
              </li>
              <li>
                <a href={`mailto:${CONTACT_EMAIL}`} className="text-muted-foreground hover:text-foreground">
                  {CONTACT_EMAIL}
                </a>
              </li>
              <li>
                <Link href="/blog" className="text-muted-foreground hover:text-foreground">
                  Blog
                </Link>
              </li>
            </ul>
          </div>
          <div>
            <h4 className="font-semibold mb-4">Legal</h4>
            <ul className="space-y-2 text-sm">
              <li>
                <Link href="/privacy-policy" className="text-muted-foreground hover:text-foreground">
                  Privacy policy
                </Link>
              </li>
              <li>
                <Link href="/terms-and-conditions" className="text-muted-foreground hover:text-foreground">
                  Terms and conditions
                </Link>
              </li>
              {/* Reopens the cookie banner; only where there is one. */}
              {analyticsWebsiteId() ? (
                <li>
                  <CookieSettingsButton className="text-left text-muted-foreground hover:text-foreground" />
                </li>
              ) : null}
            </ul>
          </div>
        </div>

        <div className="pt-8 border-t flex flex-col md:flex-row justify-between items-center gap-4 text-sm text-muted-foreground">
          <div className="space-y-1 text-center md:text-left">
            <p>© {new Date().getFullYear()} GetTrafficFast. All rights reserved.</p>
            <p className="text-xs">
              {LEGAL_OPERATOR.name}, {LEGAL_OPERATOR.town}, {LEGAL_OPERATOR.country}
              {vatNumberLine() ? ` · ${vatNumberLine()}` : ""}
            </p>
          </div>
          <div className="flex items-center gap-4">
            {SOCIAL_X_URL ? (
              <a
                href={SOCIAL_X_URL}
                target="_blank"
                rel="me noopener"
                aria-label={`${SITE_NAME} on X`}
                className="text-muted-foreground hover:text-foreground"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 fill-current">
                  <path d="M18.901 1.153h3.68l-8.04 9.19L24 22.846h-7.406l-5.8-7.584-6.638 7.584H.474l8.6-9.83L0 1.154h7.594l5.243 6.932ZM17.61 20.644h2.039L6.486 3.24H4.298Z" />
                </svg>
              </a>
            ) : null}
            {SOCIAL_LINKEDIN_URL ? (
              <a
                href={SOCIAL_LINKEDIN_URL}
                target="_blank"
                rel="me noopener"
                aria-label={`${SITE_NAME} on LinkedIn`}
                className="text-muted-foreground hover:text-foreground"
              >
                <svg viewBox="0 0 24 24" aria-hidden="true" className="h-4 w-4 fill-current">
                  <path d="M20.447 20.452h-3.554v-5.569c0-1.328-.027-3.037-1.852-3.037-1.853 0-2.136 1.445-2.136 2.939v5.667H9.351V9h3.414v1.561h.046c.477-.9 1.637-1.85 3.37-1.85 3.601 0 4.267 2.37 4.267 5.455v6.286zM5.337 7.433c-1.144 0-2.063-.926-2.063-2.065 0-1.138.92-2.063 2.063-2.063 1.14 0 2.064.925 2.064 2.063 0 1.139-.925 2.065-2.064 2.065zm1.782 13.019H3.555V9h3.564v11.452zM22.225 0H1.771C.792 0 0 .774 0 1.729v20.542C0 23.227.792 24 1.771 24h20.451C23.2 24 24 23.227 24 22.271V1.729C24 .774 23.2 0 22.222 0h.003z" />
                </svg>
              </a>
            ) : null}
            <p className="text-xs">{SITE_HOST}</p>
          </div>
        </div>
      </div>
    </footer>
  );
}

