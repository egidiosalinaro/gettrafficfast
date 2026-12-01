import * as Sentry from "@sentry/nextjs";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    await import("./sentry.server.config");
    // Refusals the provider layer recovers from (a primary model that cannot
    // pay behind a fallback that answers) still reach the operator.
    const [{ registerProviderFailureAlerts }, { createAdminClient }] = await Promise.all([
      import("./lib/alerts/provider-failure"),
      import("./lib/supabase/admin"),
    ]);
    registerProviderFailureAlerts(createAdminClient);
  }
  if (process.env.NEXT_RUNTIME === "edge") {
    await import("./sentry.edge.config");
  }
}

export const onRequestError = Sentry.captureRequestError;
