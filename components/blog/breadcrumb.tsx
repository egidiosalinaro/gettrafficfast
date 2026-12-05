import Link from "next/link";
import type { Crumb } from "@/lib/blog/structured-data";

/**
 * The visible breadcrumb, from the same trail as the BreadcrumbList JSON-LD
 * (breadcrumbTrail, lib/blog/structured-data.ts). The last crumb is the
 * current page: text, not a link.
 */
export function Breadcrumb({ trail }: { trail: readonly Crumb[] }) {
  return (
    <nav aria-label="Breadcrumb" className="mb-8 text-sm text-muted-foreground">
      <ol className="flex flex-wrap items-center gap-x-2 gap-y-1">
        {trail.map((crumb, index) => {
          const last = index === trail.length - 1;
          return (
            <li key={crumb.path} className="flex items-center gap-2">
              {last ? (
                <span aria-current="page" className="text-foreground">
                  {crumb.name}
                </span>
              ) : (
                <>
                  <Link href={crumb.path} className="hover:text-foreground transition-colors">
                    {crumb.name}
                  </Link>
                  <span aria-hidden>›</span>
                </>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
