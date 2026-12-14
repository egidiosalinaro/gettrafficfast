import * as Sentry from "@sentry/nextjs";

Sentry.init({
  // Public by design, but per deployment: unset, Sentry stays off.
  dsn: process.env.NEXT_PUBLIC_SENTRY_DSN,
  tracesSampleRate: 0.1,
  // Operator alerts are captureMessage calls. With the SDK's default
  // stack attached, Sentry titled them after the minified function that
  // sent them ("p") instead of their headline (2026-12-14). Exceptions keep
  // their own stack either way.
  attachStacktrace: false,
  enabled: process.env.NODE_ENV === "production",
});
