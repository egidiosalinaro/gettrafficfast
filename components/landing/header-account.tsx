"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { UserMenu } from "@/components/user-menu";
import { createClient } from "@/lib/supabase/client";

interface Account {
  email?: string;
  avatarUrl?: string;
}

/**
 * The header's account control: Sign In, or the signed-in user's menu.
 *
 * Read in the browser, after the page is shown, so the public pages read no
 * cookie on the server and can be served from the CDN (docs/BLOG.md,
 * "Caching"). Until 2026-12-05 the header asked the server who was signed
 * in, which made every public page dynamic and uncacheable. The session is
 * the browser's own cookie (getSession reads it locally, no request): this
 * only decides what the button shows; every page and route behind it checks
 * the session on the server, as before.
 */
export function HeaderAccount() {
  const [account, setAccount] = useState<Account | null>(null);

  useEffect(() => {
    const supabase = createClient();
    let live = true;
    const show = (user: { email?: string; user_metadata?: Record<string, unknown> } | null | undefined) => {
      if (!live) return;
      if (!user) return setAccount(null);
      const meta = user.user_metadata ?? {};
      const avatar = typeof meta.avatar_url === "string" ? meta.avatar_url : typeof meta.picture === "string" ? meta.picture : undefined;
      setAccount({ email: user.email, avatarUrl: avatar });
    };
    supabase.auth.getSession().then(({ data }) => show(data.session?.user));
    const { data } = supabase.auth.onAuthStateChange((_event, session) => show(session?.user));
    return () => {
      live = false;
      data.subscription.unsubscribe();
    };
  }, []);

  if (account) return <UserMenu userEmail={account.email} avatarUrl={account.avatarUrl} />;
  return (
    <Link href="/auth/sign-up">
      <Button variant="outline" size="sm">
        Sign In
      </Button>
    </Link>
  );
}
