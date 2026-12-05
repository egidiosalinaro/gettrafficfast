import type { Metadata, Viewport } from "next";
import { Inter } from "next/font/google";
import { ThemeProvider } from "next-themes";
import { ThemeColorSync } from "@/components/theme-color-sync";
import { CookieConsent } from "@/components/cookie-consent";
import { analyticsWebsiteId } from "@/lib/cookie-consent";
import { SITE_HOST, SITE_NAME, SITE_URL } from "@/lib/site";
import { THEME_COLOR, THEME_PROVIDER_PROPS } from "@/lib/theme";
import "./globals.css";

// The template used VERCEL_URL here, which on Vercel is the DEPLOYMENT url
// (project-hash-team.vercel.app), not the custom domain. Deployment urls sit
// behind Vercel's auth wall, so every og:image the site advertised pointed at
// a login page and no crawler (WhatsApp's included) could ever fetch it.
const defaultUrl = SITE_URL;

const ANALYTICS_WEBSITE_ID = analyticsWebsiteId();

/**
 * A browser that reads neither the manifest nor appleWebApp offers the page
 * title as the home-screen name, so the title carries no em dash.
 */
const TITLE = `${SITE_NAME}: Get found on Google, in AI answers and in threads`;

/** Search results cut near 160 characters, social cards near 125. */
const SEARCH_DESCRIPTION =
  "An article a day for your site, replies in your voice for the threads where buyers ask, and checks on whether AI answers cite you. Measured, never invented.";
const SOCIAL_DESCRIPTION =
  "Get found on Google, in AI answers, and in the threads where people ask.";

export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
  // Each theme's page colour (--background, app/globals.css), per device
  // scheme: the browser bar matches the page in light and in dark.
  themeColor: THEME_COLOR,
};

export const metadata: Metadata = {
  metadataBase: new URL(defaultUrl),
  title: TITLE,
  description: SEARCH_DESCRIPTION,
  applicationName: SITE_NAME,
  // Added to an iPhone's home screen, the app opens full screen under its
  // own name. The manifest (app/manifest.ts) says the same for Android.
  appleWebApp: {
    capable: true,
    title: SITE_NAME,
    statusBarStyle: "default",
  },
  // Every page without its own openGraph inherits this card. It replaces the
  // starter template's artwork, which is what the site advertised until now.
  // No og:url here: an inherited one named the home page as the URL of every
  // page that did not set its own (/pricing did, until 2026-12-05). The
  // public pages state their own (lib/seo/page-metadata.ts).
  openGraph: {
    title: TITLE,
    description: SOCIAL_DESCRIPTION,
    siteName: SITE_NAME,
    type: "website",
    images: [
      {
        url: "/og/home.png",
        width: 1200,
        height: 630,
        alt: "GetTrafficFast: see if AI recommends your product.",
      },
    ],
  },
  twitter: {
    card: "summary_large_image",
    title: TITLE,
    description: SOCIAL_DESCRIPTION,
    images: ["/og/home.png"],
  },
  // Two icons, and only two, so a browser has nothing wrong to pick:
  // - /icon.svg, the mark alone, which carries its own prefers-color-scheme
  //   rule: black on a light browser, white on a dark one;
  // - /favicon.ico, the white mark on a black tile, for whatever cannot draw
  //   the SVG or ignores the scheme (Google Search and its favicon service,
  //   which the site switcher uses). A tile is visible on any background.
  // The .ico says 32x32, not "any": with "any" Chrome takes it over the SVG.
  // Until 2026-11-10 the unconditional icons were the black mark on
  // transparent, which a dark tab drew as nothing, next to light and dark
  // PNGs declared with a media attribute that lost to them.
  // robots.txt must allow these files (app/robots.ts), or Google shows none.
  icons: {
    icon: [
      { url: "/favicon.ico", sizes: "32x32" },
      { url: "/icon.svg", type: "image/svg+xml" },
    ],
    apple: [{ url: "/apple-icon.png", sizes: "180x180" }],
  },
};

const inter = Inter({
  subsets: ["latin"],
  display: "swap",
  variable: "--font-inter",
});

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    // suppressHydrationWarning: next-themes sets the theme class on <html>
    // from a blocking script before React hydrates (lib/theme.ts).
    <html lang="en" suppressHydrationWarning>
      <body className={`${inter.variable} font-sans antialiased`}>
        {/* Follows the device's colour scheme; Settings → Account can pin
            Light or Dark. The config and its reasons are in lib/theme.ts. */}
        <ThemeProvider {...THEME_PROVIDER_PROPS}>
          <ThemeColorSync />
          {children}
          {/* Visitor analytics for this site, distinct from Search Console
              (docs/ANALYTICS.md). Root layout, so every route has it, the
              signed-in app included. The DataFast script loads only after
              the visitor accepts in this banner (docs/DATAFAST.md). No
              NEXT_PUBLIC_DATAFAST_WEBSITE_ID: no banner, no script. */}
          {ANALYTICS_WEBSITE_ID ? <CookieConsent websiteId={ANALYTICS_WEBSITE_ID} domain={SITE_HOST} /> : null}
        </ThemeProvider>
      </body>
    </html>
  );
}
