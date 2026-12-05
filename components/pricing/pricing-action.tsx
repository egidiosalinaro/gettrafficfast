"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { CheckoutButton } from "@/components/pricing/checkout-button";
import { createClient } from "@/lib/supabase/client";

/**
 * The price card's button on /pricing: sign up, or, signed in, start the
 * trial. Who is signed in is read in the browser so the page itself is the
 * same for everyone and is served from the CDN (docs/BLOG.md, "Caching").
 * A subscriber never sees it: the middleware sends them into the app
 * before the page (lib/supabase/middleware.ts). The checkout route checks
 * the session itself.
 */
export function PricingAction() {
  const [signedIn, setSignedIn] = useState(false);

  useEffect(() => {
    let live = true;
    createClient()
      .auth.getSession()
      .then(({ data }) => {
        if (live) setSignedIn(Boolean(data.session));
      });
    return () => {
      live = false;
    };
  }, []);

  if (signedIn) return <CheckoutButton className="w-full" />;
  return (
    <Link href="/auth/sign-up?next=%2Fpricing">
      <button className="w-full px-6 py-3 bg-primary text-primary-foreground rounded-md hover:bg-primary/90 transition">
        Sign up to continue
      </button>
    </Link>
  );
}
