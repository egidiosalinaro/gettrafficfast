"use client";

import { useState } from "react";
import { AtSign } from "lucide-react";
import { XHandleField } from "@/components/placements/x-handle-field";
import { BusyLabel, CHIP, Problem } from "@/components/placements/ui";

/**
 * X in Settings → Connections (2026-11-24; it was the "Find posts on X"
 * switch until then). The X features have no per-site switch any more: when
 * the platform has the X API on (`available`, `isXApiEnabled` read on the
 * server) they run for every site. What the site still gives is its X
 * account (`voice_settings.xHandle`), which finding the link of a posted
 * reply needs. `inferred` is the handle the site's saved reply links name,
 * shown while none is saved: it is what GTF uses until one is.
 *
 * Since 2026-11-24 the card also connects the X account GTF posts from
 * (`posting`, shown only when the deployment has X_OAUTH_CLIENT_ID and
 * X_OAUTH_CLIENT_SECRET): Connect posts to /api/integrations/x/connect,
 * which opens X's consent screen; Disconnect revokes it. Once connected, its
 * @username is the site's X account (saved as xHandle when none was), so the
 * username field is not asked for any more.
 */

export interface XPostingCardState {
  /** The deployment offers posting on X. */
  available: boolean;
  /** The connected account, or null. */
  account: { username: string; status: "connected" | "error" } | null;
  /** Post drafts of its own GTF prepares a day for the account (`xPostsPerDay`, 0 to 3, default 1). */
  postsPerDay?: number;
}

/** The line after X's consent screen sent the person back with an error (`x_error`). */
export function xConnectErrorLine(code: string): string {
  switch (code) {
    case "denied":
      return "X was not connected: the request was cancelled on X.";
    case "state_mismatch":
      return "X was not connected: the request expired or came from another browser. Try again.";
    case "site_not_found":
      return "X was not connected: that site is not on this account.";
    case "no_business":
      return "Set up your business first (Settings → Business), then connect X.";
    case "not_configured":
      return "Posting on X is not set up on GetTrafficFast.";
    case "cap_reached":
      return "X could not be connected right now: this month's allowance for X is used up. Try again next month.";
    default:
      return "X could not be connected. Try again in a minute.";
  }
}

export function XAccountCard({
  saved,
  inferred,
  available,
  hasBusiness,
  posting = { available: false, account: null },
  notice = null,
}: {
  saved: string | null;
  inferred: string | null;
  available: boolean;
  hasBusiness: boolean;
  posting?: XPostingCardState;
  /** What the last connect round trip said: connected as @username, or an error line. */
  notice?: { tone: "ok" | "error"; text: string } | null;
}) {
  const connected = posting.available && posting.account !== null;
  return (
    <div className="space-y-2 rounded-2xl border border-border bg-card px-4 py-3">
      <div className="flex min-h-[44px] items-center gap-3">
        <AtSign className="h-5 w-5 shrink-0 text-foreground" aria-hidden="true" />
        <span className="flex-1 text-[15px] font-medium">X</span>
        <span className="text-sm text-muted-foreground">{available ? "On for every site" : "Not available yet"}</span>
      </div>
      {!available && (
        <p role="status" className="pb-1 text-sm text-muted-foreground">
          Not available yet: reading X is not set up on GetTrafficFast, so nothing is searched or read on X.
        </p>
      )}
      {notice && (
        <p role="status" className={notice.tone === "error" ? "text-sm text-red-700 dark:text-red-400" : "text-sm text-emerald-700 dark:text-emerald-400"}>
          {notice.text}
        </p>
      )}
      {hasBusiness && posting.available && <XPostingRow account={posting.account} postsPerDay={posting.postsPerDay ?? 1} />}
      {hasBusiness ? (
        !connected && (
          <XHandleField
            initialValue={saved ?? ""}
            hint={
              saved
                ? "The account this site's replies on X are posted from."
                : inferred
                  ? `From your saved reply links: @${inferred}. Save it, or another one, to be sure.`
                  : "The account this site's replies on X are posted from. GTF needs it to find your replies' links on X."
            }
            className="pb-1"
          />
        )
      ) : (
        <p className="pb-1 text-xs text-muted-foreground">Set up your business first (Settings → Business).</p>
      )}
    </div>
  );
}

/** "The X account GTF posts from": Connect, or the account with Disconnect. */
export function XPostingRow({ account, postsPerDay = 1 }: { account: XPostingCardState["account"]; postsPerDay?: number }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const disconnect = async () => {
    setBusy(true);
    setError(null);
    try {
      const response = await fetch("/api/integrations/x/disconnect", { method: "POST" });
      if (!response.ok) {
        const payload = await response.json().catch(() => ({}));
        setError(typeof payload.error === "string" ? payload.error : "Could not disconnect. Try again.");
        return;
      }
      // The page reads the connection on the server: read it again.
      window.location.reload();
    } catch {
      setError("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };

  const connectForm = (label: string) => (
    <form method="post" action="/api/integrations/x/connect">
      <button type="submit" className={CHIP}>
        {label}
      </button>
    </form>
  );

  return (
    <div className="space-y-2 border-t border-border pt-2">
      <p className="text-sm font-medium">The X account GTF posts from</p>
      {account === null ? (
        <>
          <p className="text-xs text-muted-foreground">
            Connect it, and a reply to a post that mentions or quotes you gets a Post on X button: one press posts it from
            this account. GTF never posts on its own, and replies to everyone else still open in X for you to post.
          </p>
          {connectForm("Connect the X account GTF posts from")}
        </>
      ) : account.status === "error" ? (
        <>
          <p className="text-xs text-amber-700 dark:text-amber-400">
            X no longer accepts the connection to @{account.username}. Connect it again to post from GTF.
          </p>
          <div className="flex flex-wrap gap-1.5">
            {connectForm("Connect again")}
            <button type="button" disabled={busy} onClick={() => void disconnect()} className={CHIP}>
              <BusyLabel busy={busy}>Disconnect</BusyLabel>
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">
            Posting from <span className="font-medium text-foreground">@{account.username}</span>, only when you press Post on X
            (or confirm a post to your AI agent). It is also this site&apos;s X account.
          </p>
          <XPostsPerDayField initial={postsPerDay} />
          <button type="button" disabled={busy} onClick={() => void disconnect()} className={CHIP}>
            <BusyLabel busy={busy}>Disconnect</BusyLabel>
          </button>
        </>
      )}
      {error && <Problem>{error}</Problem>}
    </div>
  );
}

/** The choices of "Posts GTF prepares a day": 0 turns them off. */
export const X_POSTS_PER_DAY_CHOICES = [
  { value: 0, label: "None" },
  { value: 1, label: "1 a day" },
  { value: 2, label: "2 a day" },
  { value: 3, label: "3 a day" },
] as const;

/**
 * "Posts GTF prepares for you" (docs/X_POSTS.md): how many post drafts of
 * the site's own GTF writes a day for this account, 1 by default. Saved at
 * once through the partial PATCH of the voice settings (`xPostsPerDay`, the
 * field `update_voice_settings` takes). Each draft waits on Today: GTF never
 * posts one on its own.
 */
export function XPostsPerDayField({ initial }: { initial: number }) {
  const [value, setValue] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (next: number) => {
    const before = value;
    setValue(next);
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/business/voice-settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ xPostsPerDay: next }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setValue(before);
        setError((data && typeof data.error === "string" && data.error) || "Could not save. Try again.");
      }
    } catch {
      setValue(before);
      setError("Network error. Try again.");
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="space-y-1">
      <label className="flex flex-wrap items-center gap-2 text-sm">
        <span>Posts GTF prepares for you</span>
        <select
          value={value}
          disabled={busy}
          onChange={(event) => void save(Number(event.target.value))}
          className="min-h-11 rounded-lg border border-border bg-background px-2 text-sm md:min-h-8"
        >
          {X_POSTS_PER_DAY_CHOICES.map((choice) => (
            <option key={choice.value} value={choice.value}>
              {choice.label}
            </option>
          ))}
        </select>
      </label>
      <p className="text-xs text-muted-foreground">
        Drafts from your own articles, facts, the questions people ask and your replies that did well. Each waits on
        Today for Post on X, Edit or Skip, and expires after 48 hours. GTF never posts one on its own.
      </p>
      {error && <Problem>{error}</Problem>}
    </div>
  );
}
