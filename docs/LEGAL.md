# Legal pages

`/privacy-policy` (`app/privacy-policy/page.tsx`) and `/terms-and-conditions`
(`app/terms-and-conditions/page.tsx`), framed by
`components/legal/legal-page.tsx` (title, fixed date, anchor list, one
`<section id>` per heading). MCP directories (Anthropic, OpenAI) link to both,
and `/docs/mcp#privacy` links to `/privacy-policy#api-and-mcp`; keep the
anchors stable.

## One source: `lib/legal.ts`

| Constant | What |
| --- | --- |
| `LEGAL_LAST_UPDATED` | ISO date the texts last changed. Fixed, never `new Date()`. Change it with the text, same commit. |
| `LEGAL_OPERATOR` | Egidio Salinaro, sole proprietor (ditta individuale), Via Baccina 87, 00184 Roma, Italy. Controller and provider. |
| `LEGAL_VAT_NUMBER` | Partita IVA of the operator, printed on the privacy policy, the terms and the footer. Leave it empty in a fork: `vatNumberLine()` then returns null and no VAT line is printed. A constant, not an env var, because the footer renders it. |
| `SERVICE_PROVIDERS` | Processors of personal data for the hosted service, each with purpose, data, privacy URL and `evidence` (a file that must still contain a marker). |
| `PUBLIC_SOURCES` | Public platforms read for public data (Reddit, GitHub, Hacker News, Stack Exchange, DEV). |
| `DISABLED_INTEGRATIONS` | In the code, off in production: OpenAI images, Reddit Data API, Resend. (Perplexity and OpenAI as answer engines are in `SERVICE_PROVIDERS`, below.) The page says so. |
| `PROVIDER_MODULES` | Every file under `lib/providers`, classified `provider`, `source`, `disabled` or `internal`. |

The provider list was checked on 2026-12-01 against the production
environment's variable names (Vercel): set are Gemini, Anthropic
(`LLM_WRITER_PROVIDER`, `LLM_ARTICLE_ROTATION`), `CITATIONS_GEMINI`,
`SERPER_API_KEY`, `YOUTUBE_API_KEY`, `X_API_ENABLED` + token,
`PLACEMENTS_GITHUB`, Google OAuth (Search Console), Stripe, Sentry, Supabase;
not set are `OPENAI_API_KEY`, `PERPLEXITY_API_KEY`, `REDDIT_CLIENT_ID`,
`RESEND_API_KEY`.

OpenAI and Perplexity are listed in `SERVICE_PROVIDERS` ahead of their keys
(owner's decision, 2026-12-01): an answer engine turns on when its key is
pasted (docs/CITATIONS.md), with no code change, so the privacy page must
already name the vendor. What reaches them is the question asked, no account
data. OpenAI image generation stays in `DISABLED_INTEGRATIONS`
(`openai-images`): the key does not switch it on, `IMAGE_PROVIDER` does.
**Before setting any other unset key in production, move its vendor to
`SERVICE_PROVIDERS` and update the date.**

## What the texts rely on

- Call log retention: `TOOL_CALLS_RETENTION_DAYS` (90, `lib/tools/retention.ts`,
  daily `/api/cron/prune-tool-calls`), imported, not retyped.
- Token lifetimes: `ACCESS_TOKEN_TTL_MS`, `REFRESH_TOKEN_TTL_MS`
  (`lib/oauth/config.ts`). Expired token rows are not swept yet
  (docs/API.md, "Not built yet"); the policy says so.
- Account deletion: no self-service route. On request the owner deletes the
  auth user; every table references `auth.users` or `businesses` with
  `on delete cascade` (or `set null` for cross-links). The policy promises
  30 days.
- Search Console disconnect deletes the `analytics_connections` row (the
  refresh token); imported metrics stay (docs/ANALYTICS.md).
- Database region: Supabase project `gettrafficfast`, eu-west-3 (Paris).
  Sentry DSN: `ingest.de.sentry.io` (EU).
- DataFast loads the default script, which sets first-party cookies
  (docs/DATAFAST.md). Since 2026-11-17 it loads only after the visitor
  accepts in the cookie banner (`components/cookie-consent.tsx`,
  `lib/cookie-consent.ts`), so the policy gives consent (Art. 6(1)(a)) as
  the only legal basis for analytics. The banner follows the Garante's
  cookie guidelines (10 June 2021): no script and no analytics cookie before
  Accept, Reject as prominent as Accept, nothing pre-selected, the choice
  kept six months (`CONSENT_MAX_AGE_MONTHS`) and asked again earlier only
  when `CONSENT_VERSION` is raised, "Cookie settings" to change it (footer,
  and the policy's `#cookies` section). The Supabase session and the other
  necessary cookies need no consent; the banner and the policy say so.
  **Adding an analytics or marketing tool means putting it behind the same
  consent, raising `CONSENT_VERSION`, and updating `#cookies`.**

## Tests

`tests/legal.test.ts` (fixed date, VAT omitted when empty, every provider
file classified, every listed provider still in the code) and
`tests/legal-pages.test.tsx` (rendered pages: anchors, providers, Limited
Use, no em dash, no prices in the terms). The consent itself:
`tests/site/cookie-consent.test.tsx`.
