/**
 * When a provider runs: it is on when its key is set (the owner's decision,
 * 2026-12-01). Customers pay for the product and self-hosters pay their own
 * keys, so pasting a key is the consent; there is no second enable switch.
 *
 * The provider's own variable stays as an optional kill switch: `false`,
 * `0`, `off` or `no` turns it off despite its key. Unset, empty or anything
 * else leaves it on. What bounds the spend is each sweep's cap and the
 * per-site settings, not this.
 */

type Env = Record<string, string | undefined>;

const OFF = new Set(["false", "0", "off", "no"]);

/** True when the kill switch is set to off. */
export function switchedOff(value: string | undefined): boolean {
  return OFF.has((value ?? "").trim().toLowerCase());
}

/** On when `key` is set and `switchName` does not turn it off. */
export function providerOn(switchName: string, key: string | undefined, env: Env = process.env): boolean {
  if (!key?.trim()) return false;
  return !switchedOff(env[switchName]);
}
