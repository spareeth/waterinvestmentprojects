// Email texts for the matched bilateral meetings (5 Dec, WBG, Jacob Kim). Pure. One email per company contact
// lists all its meetings, each with its own accept link (Jacob's text, in British spelling, without em dashes);
// accepting sends the confirmation with the calendar invitation to the company and the country's delegates. Every
// email has a plain text part and an HTML part with the same content.

import { appConfig } from "@/lib/config";
import { formatClock, formatMeetingDay, MEETING_SIGNUP } from "./schedule";

export interface MeetingDelegateFacts {
  name: string;
  title: string;
}

export interface BilateralMeetingFacts {
  countryName: string;
  organisation: string;
  contactName: string;
  contactRole: string;
  /** Further people of the company on this meeting. */
  otherContacts?: { name: string; role: string }[];
  venue: string;
  startsAt: Date;
  endsAt: Date;
  projectTitles: string[];
  /** The times the company asked for (start of each 20-minute slot); empty without a sign-up. */
  requestedStarts: Date[];
  delegates: MeetingDelegateFacts[];
}

export interface ProposalFacts {
  contactName: string;
  meetings: (BilateralMeetingFacts & { acceptUrl: string })[];
}

export interface RichMailContent {
  subject: string;
  text: string;
  html: string;
}

/** "Dear …": the contact, or the company's team when further people of the company share the meeting. */
export function greetingName(m: BilateralMeetingFacts): string {
  return m.otherContacts?.length ? `${m.organisation} team` : m.contactName;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/** "Tuesday 8 December, 10:00 to 10:20" (UAE time). */
export function formatMeetingTime(startsAt: Date, endsAt: Date): string {
  return `${formatMeetingDay(startsAt)}, ${formatClock(startsAt)} to ${formatClock(endsAt)}`;
}

function requestedTime(start: Date): string {
  return formatMeetingTime(
    start,
    new Date(start.getTime() + MEETING_SIGNUP.meetingMinutes * 60_000),
  );
}

/** "waterinvestmentprojects.org" */
function siteName(): string {
  try {
    return new URL(appConfig.url).host;
  } catch {
    return appConfig.url;
  }
}

function delegatesLine(m: BilateralMeetingFacts): string {
  return m.delegates.length
    ? m.delegates
        .map((d) => (d.title ? `${d.name}, ${d.title}` : d.name))
        .join("; ")
    : `the ${m.countryName} delegation`;
}

function projectsLine(m: BilateralMeetingFacts): string {
  return m.projectTitles.length
    ? m.projectTitles.join("; ")
    : "to be confirmed";
}

/** The facts of one meeting as label and value pairs, in the order Jacob gave. */
function proposalRows(
  m: BilateralMeetingFacts,
): { label: string; value: string }[] {
  const rows = [
    { label: "Government delegates", value: delegatesLine(m) },
    { label: "Project(s) to discuss", value: projectsLine(m) },
  ];
  if (m.requestedStarts.length) {
    rows.push({
      label: "Requested meeting time(s)",
      value: [...m.requestedStarts]
        .sort((a, b) => a.getTime() - b.getTime())
        .map(requestedTime)
        .join("; "),
    });
  }
  rows.push(
    {
      label: "Matched meeting time",
      value: `${formatMeetingTime(m.startsAt, m.endsAt)} (UAE time)`,
    },
    { label: "Venue", value: m.venue },
  );
  return rows;
}

function paragraphsHtml(paragraphs: string[]): string {
  return paragraphs
    .map((p) => `<p style="margin:0 0 14px">${escapeHtml(p)}</p>`)
    .join("\n");
}

function layoutHtml(body: string): string {
  return [
    '<!DOCTYPE html><html lang="en"><body style="margin:0;padding:0;background:#ffffff">',
    '<div style="max-width:640px;margin:0 auto;padding:24px 20px;font-family:Arial,Helvetica,sans-serif;font-size:15px;line-height:1.5;color:#1f2937">',
    body,
    "</div></body></html>",
  ].join("\n");
}

const SIGN_OFF = ["Kind regards,", `${appConfig.summit.name} team`];

/**
 * The matching email to one company contact (Jacob's template, 4 Dec). Every meeting has an accept link; the
 * calendar invitations follow once it is accepted.
 */
export function proposalEmail(facts: ProposalFacts): RichMailContent {
  const multiple = facts.meetings.length > 1;
  const intro = [
    `Dear ${facts.contactName},`,
    `Thank you for signing up for the bilateral PPP project discussions as part of the ${appConfig.summit.name} at the ${appConfig.summit.conference} on ${siteName()}!`,
    "We are happy to notify you that you have been matched to meet one-on-one with the government delegates of the PPP projects that you have expressed interest in on the portal.",
    `Below ${multiple ? "are the links" : "is the link"} to accept your ${multiple ? "meetings" : "meeting"}. This step is required for the meeting to be confirmed; the calendar invitations will then be sent to both you and the government delegates.`,
    `Please note that we tried to accommodate as many of your originally requested time slots as possible. However, due to a great amount of interest from registrants and a few last-minute scheduling changes of government delegates, some of the matched meeting times may be different from what you originally requested. For any questions and concerns, please reply to this email: ${appConfig.meetingTeamNames} are in copy.`,
  ];

  const textBlocks = facts.meetings.map((m, i) =>
    [
      `Meeting ${i + 1}: ${m.countryName}`,
      ...proposalRows(m).map((r) => `${r.label}: ${r.value}`),
      `Accept this meeting: ${m.acceptUrl}`,
    ].join("\n"),
  );
  const text = [...intro, ...textBlocks, SIGN_OFF.join("\n\n")].join("\n\n");

  const htmlBlocks = facts.meetings.map((m, i) =>
    [
      '<div style="margin:0 0 18px;padding:16px;border:1px solid #d1d5db;border-radius:8px">',
      `<p style="margin:0 0 10px;font-size:16px;font-weight:bold;color:#0b2a4a">Meeting ${i + 1}: ${escapeHtml(m.countryName)}</p>`,
      ...proposalRows(m).map(
        (r) =>
          `<p style="margin:0 0 6px"><strong>${escapeHtml(r.label)}:</strong> ${escapeHtml(r.value)}</p>`,
      ),
      `<p style="margin:14px 0 0"><a href="${escapeHtml(m.acceptUrl)}" style="display:inline-block;background:#0b6e4f;color:#ffffff;text-decoration:none;font-weight:bold;padding:10px 20px;border-radius:6px">Click to accept</a></p>`,
      "</div>",
    ].join("\n"),
  );
  const html = layoutHtml(
    [
      paragraphsHtml(intro),
      ...htmlBlocks,
      paragraphsHtml(["Kind regards,"]),
      `<p style="margin:0">${escapeHtml(SIGN_OFF[1])}</p>`,
    ].join("\n"),
  );

  return {
    subject: `You are matched! Please accept your one-on-one PPP project ${multiple ? "meetings" : "meeting"} at the ${appConfig.summit.name}, 8 and 9 December`,
    text,
    html,
  };
}

function personLine(name: string, title: string): string {
  return title ? `${name}, ${title}` : name;
}

/** Attendees by side, as listed in the invitation email and the calendar entry. */
function attendeeGroups(
  m: BilateralMeetingFacts,
): { heading: string; people: string[] }[] {
  return [
    {
      heading: m.countryName,
      people: m.delegates.length
        ? m.delegates.map((d) => personLine(d.name, d.title))
        : [`The ${m.countryName} delegation`],
    },
    {
      heading: m.organisation,
      people: [
        personLine(m.contactName, m.contactRole),
        ...(m.otherContacts ?? []).map((c) => personLine(c.name, c.role)),
      ],
    },
  ];
}

function attendeeLines(m: BilateralMeetingFacts): string[] {
  return attendeeGroups(m).flatMap((g) => [
    `${g.heading}:`,
    ...g.people.map((p) => `- ${p}`),
  ]);
}

export function inviteSummary(m: BilateralMeetingFacts): string {
  return `Bilateral meeting: ${m.organisation} and ${m.countryName} (${appConfig.summit.name})`;
}

/** The calendar entry's description: what, where and who. */
export function inviteDescription(m: BilateralMeetingFacts): string {
  return [
    `${appConfig.summit.name}, ${appConfig.summit.conference}, ${appConfig.summit.city}.`,
    `Bilateral meeting between ${m.organisation} and the ${m.countryName} delegation.`,
    `Time: ${formatMeetingTime(m.startsAt, m.endsAt)} (UAE time)`,
    `Venue: ${m.venue}`,
    `Project(s) to discuss: ${projectsLine(m)}`,
    "",
    "Attending",
    ...attendeeLines(m),
    "",
    `Questions: reply to the invitation email (${appConfig.meetingTeamNames} are in copy).`,
  ].join("\n");
}

/**
 * The confirmation that carries the calendar invitation, to the company contact and the country's delegates with
 * the Summit team in copy. `update` for a changed time or room; `cancel` removes the meeting from calendars.
 */
export function inviteEmail(
  m: BilateralMeetingFacts,
  kind: "confirmed" | "update" | "cancel" = "confirmed",
): RichMailContent {
  const time = `${formatMeetingTime(m.startsAt, m.endsAt)} (UAE time)`;
  const lead = {
    confirmed: `This bilateral meeting at the ${appConfig.summit.name} is confirmed. The calendar invitation is attached; please accept it to add the meeting to your calendar.`,
    update: `The time or venue of this bilateral meeting at the ${appConfig.summit.name} has changed. The updated calendar invitation is attached.`,
    cancel: `This bilateral meeting at the ${appConfig.summit.name} has been cancelled. The attached cancellation removes it from your calendar.`,
  }[kind];
  const subjectLead = {
    confirmed: "Confirmed",
    update: "Updated",
    cancel: "Cancelled",
  }[kind];
  const details = [
    {
      label: "Meeting",
      value: `${m.organisation} and the ${m.countryName} delegation`,
    },
    { label: "Time", value: time },
    { label: "Venue", value: m.venue },
    { label: "Project(s) to discuss", value: projectsLine(m) },
  ];
  const closing = `For any questions, please reply to this email: ${appConfig.meetingTeamNames} are in copy.`;

  const text = [
    "Dear all,",
    lead,
    details.map((d) => `${d.label}: ${d.value}`).join("\n"),
    ["Attending", ...attendeeLines(m)].join("\n"),
    closing,
    SIGN_OFF.join("\n\n"),
  ].join("\n\n");

  const attendeesHtml = attendeeGroups(m)
    .map(
      (g) =>
        `<p style="margin:8px 0 4px"><strong>${escapeHtml(g.heading)}</strong></p>` +
        `<ul style="margin:0 0 6px;padding-left:20px">${g.people.map((p) => `<li>${escapeHtml(p)}</li>`).join("")}</ul>`,
    )
    .join("\n");
  const html = layoutHtml(
    [
      paragraphsHtml(["Dear all,", lead]),
      '<div style="margin:0 0 18px;padding:16px;border:1px solid #d1d5db;border-radius:8px">',
      ...details.map(
        (d) =>
          `<p style="margin:0 0 6px"><strong>${escapeHtml(d.label)}:</strong> ${escapeHtml(d.value)}</p>`,
      ),
      "</div>",
      '<p style="margin:0 0 4px;font-weight:bold">Attending</p>',
      attendeesHtml,
      paragraphsHtml([closing, "Kind regards,"]),
      `<p style="margin:0">${escapeHtml(SIGN_OFF[1])}</p>`,
    ].join("\n"),
  );

  return {
    subject: `${subjectLead}: ${m.organisation} and ${m.countryName}, ${time}`,
    text,
    html,
  };
}

/** To the Summit mailbox when a company accepts. */
export function acceptedNotice(
  m: BilateralMeetingFacts,
  meetingId: string,
  at: Date,
): { subject: string; text: string } {
  const time = `${formatMeetingTime(m.startsAt, m.endsAt)} (UAE time)`;
  return {
    subject: `Meeting accepted: ${m.organisation} and ${m.countryName}, ${time}`,
    text: [
      `${m.contactName} (${m.organisation}) accepted the bilateral meeting with the ${m.countryName} delegation.`,
      "",
      `Time: ${time}`,
      `Venue: ${m.venue}`,
      `Accepted: ${formatMeetingDay(at)}, ${formatClock(at)} (UAE time)`,
      "",
      "The calendar invitation went to the company contact and the delegates with an email address.",
      "",
      `Reference: ${meetingId}`,
    ].join("\n"),
  };
}
