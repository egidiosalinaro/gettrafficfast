import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { requiresSignIn } from "@/lib/public-paths";
import { readLiveSubscription } from "@/lib/subscription-live";
import { billingDisabled } from "@/lib/billing-mode";
import { APP_HOME } from "@/lib/app-home";
import { hasEnvVars } from "../utils";

export async function updateSession(request: NextRequest) {
  let supabaseResponse = NextResponse.next({
    request,
  });

  // If the env vars are not set, skip middleware check. You can remove this
  // once you setup the project.
  if (!hasEnvVars) {
    return supabaseResponse;
  }

  // With Fluid compute, don't put this client in a global environment
  // variable. Always create a new one on each request.
  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL!,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY!,
    {
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value),
          );
          supabaseResponse = NextResponse.next({
            request,
          });
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options),
          );
        },
      },
    },
  );

  // Do not run code between createServerClient and
  // supabase.auth.getClaims(). A simple mistake could make it very hard to debug
  // issues with users being randomly logged out.

  // IMPORTANT: If you remove getClaims() and you use server-side rendering
  // with the Supabase client, your users may be randomly logged out.
  // Skip middleware for API routes (especially webhooks)
  if (request.nextUrl.pathname.startsWith("/api/")) {
    return supabaseResponse;
  }

  const { data } = await supabase.auth.getClaims();
  const user = data?.claims;

  // Only the signed-in product sends a signed-out visitor to sign-up
  // (lib/public-paths.ts). Public pages, the sitemap and robots.txt are
  // served, and a path that does not exist reaches the router and answers
  // 404: a crawler that is redirected to the sign-up form receives HTML,
  // which is how Search Console once read the form as the sitemap.
  if (!user && requiresSignIn(request.nextUrl.pathname)) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/sign-up";
    return NextResponse.redirect(url);
  }

  // A subscriber has nothing to buy on /pricing: send them into the app.
  // Decided here rather than in the page, so the page itself reads no
  // session and can be served from the CDN (docs/BLOG.md, "Caching").
  if (user && request.nextUrl.pathname === "/pricing") {
    const subscribed = billingDisabled() || (await readLiveSubscription(supabase, String(user.sub)));
    if (subscribed) {
      const url = request.nextUrl.clone();
      url.pathname = APP_HOME;
      url.search = "";
      return withCookies(NextResponse.redirect(url), supabaseResponse);
    }
  }

  // IMPORTANT: You *must* return the supabaseResponse object as it is.
  // If you're creating a new response object with NextResponse.next() make sure to:
  // 1. Pass the request in it, like so:
  //    const myNewResponse = NextResponse.next({ request })
  // 2. Copy over the cookies, like so:
  //    myNewResponse.cookies.setAll(supabaseResponse.cookies.getAll())
  // 3. Change the myNewResponse object to fit your needs, but avoid changing
  //    the cookies!
  // 4. Finally:
  //    return myNewResponse
  // If this is not done, you may be causing the browser and server to go out
  // of sync and terminate the user's session prematurely!

  return supabaseResponse;
}

/** A redirect that carries the cookies the session refresh set, so the session is not lost. */
function withCookies(response: NextResponse, from: NextResponse): NextResponse {
  from.cookies.getAll().forEach((cookie) => response.cookies.set(cookie));
  return response;
}
