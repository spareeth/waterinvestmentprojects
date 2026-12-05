import type { Metadata } from "next";
import { headers } from "next/headers";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { PartnerStrip } from "@/components/brand/partner-logos";
import { SiteHeader } from "@/components/site-header";
import { Button } from "@/components/ui/button";
import { requestMetaFrom } from "@/lib/audit";
import { takeToken } from "@/lib/auth/rate-limit";
import { appConfig } from "@/lib/config";
import {
  type BilateralMeetingFacts,
  formatMeetingTime,
  greetingName,
} from "@/lib/meetings/bilateral-emails";
import { openAcceptLink } from "@/lib/meetings/bilateral";
import { acceptMeetingAction } from "./actions";

// Reads the database on the server before rendering, so it may block.
export const instant = false;

export const metadata: Metadata = {
  title: "Accept your meeting",
  // The token is in the URL: never send it to another site in a Referer header.
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

function Shell({ title, children }: { title: string; children: ReactNode }) {
  return (
    <>
      <SiteHeader />
      <main className="flex flex-1 flex-col items-center px-4 py-10 sm:py-14">
        <section
          aria-labelledby="page-title"
          className="w-full max-w-2xl rounded-xl border bg-card p-6 shadow-sm sm:p-8"
        >
          <h1
            id="page-title"
            className="text-2xl font-semibold tracking-tight text-brand-navy"
          >
            {title}
          </h1>
          <div className="mt-4 flex flex-col gap-4 text-sm">{children}</div>
        </section>
        <PartnerStrip partners={appConfig.partners} className="mt-8" />
        <p className="mt-6 text-center text-xs text-muted-foreground">
          {appConfig.tagline} · {appConfig.copyright}
        </p>
      </main>
    </>
  );
}

function MeetingDetails({ meeting }: { meeting: BilateralMeetingFacts }) {
  const rows: [string, string][] = [
    [
      "Meeting",
      `${meeting.organisation} and the ${meeting.countryName} delegation`,
    ],
    [
      "Time",
      `${formatMeetingTime(meeting.startsAt, meeting.endsAt)} (UAE time)`,
    ],
    ["Venue", meeting.venue],
    [
      "Project(s) to discuss",
      meeting.projectTitles.length
        ? meeting.projectTitles.join("; ")
        : "To be confirmed",
    ],
    [
      "Government delegates",
      meeting.delegates.length
        ? meeting.delegates
            .map((d) => (d.title ? `${d.name}, ${d.title}` : d.name))
            .join("; ")
        : `The ${meeting.countryName} delegation`,
    ],
  ];
  return (
    <dl className="grid gap-x-4 gap-y-2 rounded-lg border bg-muted/30 p-4 sm:grid-cols-[auto_1fr]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="font-medium text-brand-navy">{label}</dt>
          <dd className="text-foreground">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

const MESSAGES = {
  not_found: {
    title: "Link not valid",
    body: `This link is not valid. Please use the latest email from the ${appConfig.summit.name} team, or reply to it if you need help.`,
  },
  cancelled: {
    title: "Meeting cancelled",
    body: `This meeting has been cancelled. If you have questions, please reply to the email from the ${appConfig.summit.name} team.`,
  },
  preview: {
    title: "Preview link",
    body: "This is a preview of the matching email. The company's own email has a working link here.",
  },
  busy: {
    title: "Please wait a moment",
    body: "Too many attempts from this connection. Please try again in a few minutes.",
  },
} as const;

/**
 * 5 Dec (WBG, Jacob Kim): a company accepts one matched bilateral meeting. No account: the token in its matching
 * email opens this one meeting only. Opening the page changes nothing; the button accepts, and the calendar
 * invitation then goes to the company and the government delegates. Rate limited per IP; openings are audited.
 */
export default async function AcceptMeetingPage({
  params,
  searchParams,
}: PageProps<"/meetings/accept/[token]">) {
  await connection();
  const { token: raw } = await params;
  const token = decodeURIComponent(raw);
  const meta = requestMetaFrom(await headers());
  const busy = (await searchParams).busy === "1";

  if (busy || !takeToken("meetingAcceptOpen", meta.ip)) {
    return (
      <Shell title={MESSAGES.busy.title}>
        <p className="text-muted-foreground">{MESSAGES.busy.body}</p>
      </Shell>
    );
  }

  const view = await openAcceptLink(token, { meta });
  if (
    view.state === "not_found" ||
    view.state === "cancelled" ||
    view.state === "preview"
  ) {
    const m = MESSAGES[view.state];
    return (
      <Shell title={m.title}>
        <p className="text-muted-foreground">{m.body}</p>
      </Shell>
    );
  }

  const meeting = view.meeting!;
  if (view.state === "accepted") {
    return (
      <Shell title="Meeting confirmed">
        <p>
          Thank you. Your meeting with the {meeting.countryName} delegation is
          confirmed.
          {view.invited
            ? " The calendar invitation has been sent to you and the government delegates."
            : " The calendar invitation will follow shortly."}{" "}
          If you do not see it in your inbox within a few minutes, please check
          your junk or spam folder.
        </p>
        <MeetingDetails meeting={meeting} />
        <p className="text-muted-foreground">
          For any questions, please reply to the email from the{" "}
          {appConfig.summit.name} team.
        </p>
      </Shell>
    );
  }

  return (
    <Shell title="Accept your meeting">
      <p>
        Dear {greetingName(meeting)}, please check the details below and accept
        the meeting. Once you accept, the calendar invitation is sent to you and
        the government delegates.
      </p>
      <MeetingDetails meeting={meeting} />
      <form action={acceptMeetingAction.bind(null, token)}>
        <Button type="submit" size="lg">
          Accept this meeting
        </Button>
      </form>
      <p className="text-muted-foreground">
        If this time does not work for you, please reply to the email from the{" "}
        {appConfig.summit.name} team instead.
      </p>
    </Shell>
  );
}
