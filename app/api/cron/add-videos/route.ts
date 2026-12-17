import { NextRequest, NextResponse } from "next/server";
import * as Sentry from "@sentry/nextjs";
import { createAdminClient } from "@/lib/supabase/admin";
import { isCronAuthorized } from "@/lib/cron-auth";
import { addVideosToPublished } from "@/lib/media/video-backfill";
import { getVideoProvider } from "@/lib/providers/video/registry";

/**
 * Daily: a video on the articles published before (lib/media/video-backfill.ts,
 * docs/MEDIA.md "Videos"). At most VIDEO_BACKFILL_DAILY_ARTICLES articles for
 * the whole platform, inside a 270-second budget. At 11:10 UTC, after the
 * morning's articles were written and their searches spent.
 */

export const maxDuration = 300;

const TIME_BUDGET_MS = 270_000;

async function run(request: NextRequest) {
  if (!isCronAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  const provider = getVideoProvider();
  if (!provider) return NextResponse.json({ skipped: "no video provider configured" });
  try {
    const result = await addVideosToPublished({
      admin: createAdminClient(),
      provider,
      deadline: Date.now() + TIME_BUDGET_MS,
    });
    return NextResponse.json(result);
  } catch (err) {
    Sentry.captureException(err, { tags: { stage: "video_backfill" } });
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  return run(request);
}

export async function POST(request: NextRequest) {
  return run(request);
}
