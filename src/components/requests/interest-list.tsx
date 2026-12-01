import Link from "next/link";
import { formatUaeTime } from "@/lib/submission/format";

// List of expressions of interest (2 Dec): the investor's own on My sign-ups, a country's (read only) or every
// country's (admins) on the Meeting sign-ups page.

export interface InterestRow {
  id: string;
  status: "ACTIVE" | "WITHDRAWN";
  contactName: string;
  contactEmail: string;
  organisation: string;
  role: string;
  note: string;
  createdAt: Date;
  updatedAt: Date;
  project: {
    id: string;
    title: string;
    virtualOnly: boolean;
    country: { id: string; name: string };
  };
}

export function InterestList({
  rows,
  mine = false,
  empty,
}: {
  rows: InterestRow[];
  /** The investor's own list: links to the project, no contact line. */
  mine?: boolean;
  empty: string;
}) {
  if (rows.length === 0) {
    return (
      <p className="rounded-xl border bg-card p-6 text-muted-foreground">
        {empty}
      </p>
    );
  }
  return (
    <ul className="flex flex-col gap-3">
      {rows.map((r) => (
        <li
          key={r.id}
          className="flex flex-col gap-2 rounded-xl border bg-card p-5"
        >
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <h3 className="text-base font-semibold text-brand-navy">
              {mine ? (
                <Link href={`/pipeline/${r.project.id}`} className="link">
                  {r.project.title}
                </Link>
              ) : (
                r.project.title
              )}
            </h3>
            <span
              className={
                r.status === "ACTIVE"
                  ? "rounded-full bg-water-100 px-2 py-0.5 text-xs font-semibold text-water-800"
                  : "rounded-full bg-muted px-2 py-0.5 text-xs font-semibold text-muted-foreground"
              }
            >
              {r.status === "ACTIVE" ? "Interested" : "Withdrawn"}
            </span>
          </div>
          <p className="text-sm text-muted-foreground">
            {r.project.country.name}
            {r.project.virtualOnly ? " · virtual meetings only" : ""} ·
            registered {formatUaeTime(r.createdAt)}
            {r.updatedAt.getTime() - r.createdAt.getTime() > 60_000
              ? ` · changed ${formatUaeTime(r.updatedAt)}`
              : ""}
          </p>
          <div className="text-sm">
            <p className="font-medium">
              {r.contactName}, {r.role}, {r.organisation}
            </p>
            {mine ? null : (
              <a href={`mailto:${r.contactEmail}`} className="link">
                {r.contactEmail}
              </a>
            )}
          </div>
          {r.note ? (
            <p className="rounded-lg bg-muted px-3 py-2 text-sm whitespace-pre-line">
              {r.note}
            </p>
          ) : null}
        </li>
      ))}
    </ul>
  );
}
