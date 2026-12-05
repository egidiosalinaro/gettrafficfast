/**
 * The one plan's name, price and trial, in one place.
 *
 * The price card (components/landing/plan-card.tsx), the sign-up page, the
 * /pricing title and its SoftwareApplication JSON-LD all read these, so the
 * structured data cannot state a price the page does not show. Changing the
 * price here changes every one of them; the Stripe price is set in Stripe.
 */
export const PLAN_NAME = "Business";
export const PLAN_PRICE_USD = 79;
export const TRIAL_DAYS = 3;
