import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cron-auth";
import { runXOwnPosts } from "@/lib/x-posts/daily";

/**
 * The day's posts of the site's own on X (docs/X_POSTS.md): one `x-own-post`
 * job per site with a connected X account, at most 20 a run, the sites
 * drafted longest ago first, each site once a UTC day. Four times a day
 * (`vercel.json`). Drafts only: nothing is posted on X.
 */

export const maxDuration = 60;

async function run(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  try {
    return NextResponse.json(await runXOwnPosts({ admin: createAdminClient() }));
  } catch (err) {
    Sentry.captureException(err, { tags: { stage: "x_own_posts" } });
    const message = err instanceof Error ? err.message : String(err);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
