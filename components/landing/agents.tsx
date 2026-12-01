import Link from "next/link";

export function Agents() {
  return (
    <section className="w-full max-w-[1100px] mx-auto px-5 py-20">
      <div className="rounded-lg border bg-card p-8 md:flex md:items-center md:justify-between md:gap-8">
        <div className="max-w-2xl">
          <h2 className="text-3xl font-bold mb-3">Run it from Claude or ChatGPT</h2>
          <p className="text-foreground/70">
            Every action in the app is also a tool over MCP. Connect
            GetTrafficFast to claude.ai, ChatGPT or Claude Code and ask it to
            &ldquo;Run my day&rdquo; or &ldquo;Review my week&rdquo;. Same plan,
            same limits.
          </p>
        </div>
        <Link
          href="/docs/mcp"
          className="mt-6 inline-block shrink-0 text-sm font-medium underline underline-offset-4 hover:opacity-70 md:mt-0"
        >
          How to connect
        </Link>
      </div>
    </section>
  );
}
