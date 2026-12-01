const POINTS = [
  {
    title: "Autopilot keeps two weeks ahead",
    body: "The calendar is filled 14 days ahead and the keyword pool is topped up before it runs dry. Any article can be taken off the calendar before its day.",
  },
  {
    title: "A failed article fixes itself or is skipped",
    body: "An article that fails a quality check is repaired, or the day moves on without it. Nothing broken is published, and nothing waits for you.",
  },
  {
    title: "Today is one list",
    body: "The replies worth posting, what publishes next, and the one thing to do. Most days it takes about 20 minutes.",
  },
];

export function RunsItself() {
  return (
    <section className="w-full max-w-[1100px] mx-auto px-5 py-20">
      <div className="mb-12 max-w-2xl">
        <h2 className="text-4xl font-bold mb-4">Built for people without a content team</h2>
        <p className="text-xl text-foreground/70">
          Every feature is on by default. You do not configure a pipeline:
          you read, post and move on.
        </p>
      </div>
      <div className="grid gap-4 md:grid-cols-3">
        {POINTS.map((point) => (
          <div key={point.title} className="rounded-lg border bg-card p-6">
            <h3 className="text-xl font-semibold mb-2">{point.title}</h3>
            <p className="text-sm text-foreground/70">{point.body}</p>
          </div>
        ))}
      </div>
    </section>
  );
}
