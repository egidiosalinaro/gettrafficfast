/**
 * The shape of Growth, the signed-in screen that answers "am I growing?",
 * drawn so a visitor can see it before they have an account.
 *
 * It is a picture of the layout, not a measurement. No rate, no customer,
 * no "trending up". A number here would be an invented result.
 */
export function ProductPreview() {
  return (
    <section id="growth" className="w-full max-w-[1100px] mx-auto px-5 py-20">
      <div className="mb-10 max-w-2xl">
        <h2 className="text-4xl font-bold mb-4">Am I growing? One screen answers.</h2>
        <p className="text-xl text-foreground/70">
          Growth compares the last 7 or 28 days with the period before:
          what Google counted, what AI answers cited, and what your replies
          on X brought.
        </p>
      </div>

      <div className="rounded-xl border bg-card shadow-sm overflow-hidden text-left">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b px-4 py-3">
          <div className="flex items-center gap-3 text-sm">
            <span className="font-semibold">Growth</span>
            <span className="rounded-md border px-2 py-0.5 text-xs text-muted-foreground">
              Example · not a measurement
            </span>
          </div>
          <div className="flex gap-2 text-xs text-muted-foreground">
            <span className="rounded-md bg-primary px-2 py-1 font-medium text-primary-foreground">7 days</span>
            <span className="rounded-md border bg-background px-2 py-1">28 days</span>
          </div>
        </div>

        <div className="grid gap-3 p-4 md:grid-cols-3">
          <PreviewBlock
            title="Google"
            rows={[
              ["Clicks", "from Search Console"],
              ["Impressions", "from Search Console"],
              ["Pages on Google", "indexed, or Google's reason why not"],
            ]}
          />
          <PreviewBlock
            title="AI answers"
            rows={[
              ["Each engine", "cited, of the prompts asked"],
              ["Sources", "the URLs it returned"],
              ["A prompt not run yet", "not measured"],
            ]}
          />
          <PreviewBlock
            title="Replies on X"
            rows={[
              ["Replies posted", "with their links"],
              ["Views and likes", "per reply"],
              ["Followers", "against the period before"],
            ]}
          />
        </div>
        <p className="px-4 pb-4 text-xs text-muted-foreground">
          One rate per engine, never averaged. AI citations are a sample of
          the prompts you chose, not every answer an engine gives; Google&rsquo;s
          numbers are counted by Google.
        </p>
      </div>
    </section>
  );
}

function PreviewBlock({ title, rows }: { title: string; rows: [string, string][] }) {
  return (
    <div className="rounded-lg border bg-muted/20 p-3">
      <div className="mb-2 text-sm font-semibold">{title}</div>
      <dl className="space-y-2">
        {rows.map(([label, value]) => (
          <div key={label}>
            <dt className="text-xs font-medium">{label}</dt>
            <dd className="text-xs text-muted-foreground">{value}</dd>
          </div>
        ))}
      </dl>
    </div>
  );
}
