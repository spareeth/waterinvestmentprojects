import "server-only";
import { z } from "zod";
import {
  MeetingSignupStatus,
  ScheduledMeetingStatus,
} from "@/generated/prisma/enums";
import { type RequestMeta, writeAudit } from "@/lib/audit";
import {
  generateMeetingAcceptToken,
  hashMeetingAcceptToken,
  resolveMeetingAcceptToken,
} from "@/lib/authz/meeting-accept";
import { appConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { type Env, getEnv } from "@/lib/env";
import { type Mailer, notifySummitTeam, sendMail } from "@/lib/mail";
import {
  acceptedNotice,
  type BilateralMeetingFacts,
  inviteDescription,
  inviteEmail,
  inviteSummary,
  proposalEmail,
} from "./bilateral-emails";
import { buildIcs, type IcsAttendee } from "./ics";
import { uaeTime } from "./schedule";

// Matched bilateral meetings (5 Dec, WBG, Jacob Kim). The Summit team imports Jacob's final schedule (the server
// script scripts/bilaterals.ts), checks the review list, then sends one matching email per company contact. Each
// meeting in it has its own accept link (/meetings/accept/<token>, no account); accepting sends the calendar
// invitation to the company contact and the country's delegates, the Summit team in copy (MEETING_CC), and tells
// the Summit mailbox. Times are changed by hand only (no automatic suggestions): move and cancel send an updated
// invitation or a cancellation under the same calendar UID. Every step is audited; emails go out after the change
// has been saved and never undo it.

export const BILATERAL_AUDIT = {
  IMPORT: "scheduled_meeting.import",
  PROPOSAL_SENT: "scheduled_meeting.proposal_sent",
  VIEW: "scheduled_meeting.view",
  ACCEPT: "scheduled_meeting.accept",
  INVITE_SENT: "scheduled_meeting.invite_sent",
  MOVE: "scheduled_meeting.move",
  CANCEL: "scheduled_meeting.cancel",
} as const;

export type BilateralErrorCode = "not_found" | "already_sent" | "invalid";

export class BilateralError extends Error {
  constructor(
    readonly code: BilateralErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "BilateralError";
  }
}

type Client = typeof db;

export interface BilateralOptions {
  client?: Client;
  mailer?: Mailer;
  meta?: RequestMeta;
  env?: Env;
  now?: Date;
}

// ---------------------------------------------------------------------------
// Import
// ---------------------------------------------------------------------------

const LOCAL_TIME = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})$/;

const meetingInputSchema = z.object({
  country: z.string().trim().min(1),
  organisation: z.string().trim().min(1),
  /** The portal sign-up the meeting answers; absent for companies without one (Citi). */
  signupId: z.string().trim().min(1).optional(),
  /** Overrides the sign-up's contact, or the contact of a company without a sign-up. */
  contactName: z.string().trim().min(1).optional(),
  contactEmail: z.email().optional(),
  contactRole: z.string().trim().optional(),
  /** Further sign-ups of the same company for this country, combined into this meeting. */
  extraSignupIds: z.array(z.string().trim().min(1)).default([]),
  /** Further people of the company without a sign-up of their own. */
  extraContacts: z
    .array(
      z.object({
        name: z.string().trim().min(1),
        email: z.email(),
        role: z.string().trim().default(""),
      }),
    )
    .default([]),
  /** UAE local time, "2026-12-08T10:00". */
  start: z
    .string()
    .regex(LOCAL_TIME, "use UAE local time, e.g. 2026-12-08T10:00"),
  minutes: z.number().int().min(5).max(240).default(20),
  venue: z.string().trim().min(1),
  counterproposed: z.boolean().default(false),
  /** Project titles of the country, replacing the ones ticked on the sign-up. */
  projects: z.array(z.string().trim().min(1)).optional(),
});

const delegateInputSchema = z.object({
  country: z.string().trim().min(1),
  name: z.string().trim().min(1),
  title: z.string().trim().default(""),
  email: z.email().nullable().optional(),
});

export const scheduleInputSchema = z.object({
  meetings: z.array(meetingInputSchema).min(1),
  delegates: z.array(delegateInputSchema).default([]),
});

export type ScheduleInput = z.input<typeof scheduleInputSchema>;

export interface ScheduleRow {
  country: string;
  organisation: string;
  signupId: string | null;
  contactName: string;
  contactEmail: string;
  contactRole: string;
  extraContacts: ExtraContact[];
  startsAt: Date;
  endsAt: Date;
  venue: string;
  counterproposed: boolean;
  projectTitles: string[];
  requestedStarts: Date[];
  delegates: number;
  delegatesWithEmail: number;
}

export interface ExtraContact {
  name: string;
  email: string;
  role: string;
}

const extraContactsSchema = z.array(
  z.object({ name: z.string(), email: z.string(), role: z.string() }),
);

/** The stored `extraContacts` JSON; anything unreadable counts as none. */
function extraContactsOf(value: unknown): ExtraContact[] {
  const parsed = extraContactsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export interface ImportResult {
  rows: ScheduleRow[];
  problems: string[];
  /** Shown but not blocking: the same person in two meetings at the same time. */
  warnings: string[];
  applied: boolean;
}

/**
 * Checks Jacob's schedule against the portal (countries, sign-ups, projects) and returns the review list. With
 * `apply` and no problems, replaces the scheduled meetings and the delegates of the countries listed. Refused once
 * any matching email has gone out, so a re-import can never orphan a link a company already holds.
 */
export async function importSchedule(
  raw: unknown,
  {
    client = db,
    apply = false,
    meta,
  }: { client?: Client; apply?: boolean; meta?: RequestMeta } = {},
): Promise<ImportResult> {
  const parsed = scheduleInputSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      rows: [],
      problems: parsed.error.issues.map(
        (i) => `${i.path.join(".") || "file"}: ${i.message}`,
      ),
      warnings: [],
      applied: false,
    };
  }
  const input = parsed.data;
  const problems: string[] = [];
  const warnings: string[] = [];

  const countryNames = [
    ...new Set([
      ...input.meetings.map((m) => m.country),
      ...input.delegates.map((d) => d.country),
    ]),
  ];
  const countries = await client.country.findMany({
    where: { name: { in: countryNames } },
    select: { id: true, name: true },
  });
  const countryByName = new Map(countries.map((c) => [c.name, c]));
  for (const name of countryNames) {
    if (!countryByName.has(name))
      problems.push(`Country "${name}" is not in the portal.`);
  }

  const signupIds = input.meetings.flatMap((m) => [
    ...(m.signupId ? [m.signupId] : []),
    ...m.extraSignupIds,
  ]);
  const signups = await client.meetingSignup.findMany({
    where: { id: { in: signupIds } },
    select: {
      id: true,
      countryId: true,
      status: true,
      contactName: true,
      contactEmail: true,
      organisation: true,
      role: true,
      slotStarts: true,
      projects: { select: { project: { select: { title: true } } } },
    },
  });
  const signupById = new Map(signups.map((s) => [s.id, s]));
  const projects = await client.project.findMany({
    where: { countryId: { in: countries.map((c) => c.id) } },
    select: { countryId: true, title: true },
  });

  const delegatesByCountry = new Map<string, typeof input.delegates>();
  for (const d of input.delegates) {
    const list = delegatesByCountry.get(d.country) ?? [];
    list.push(d);
    delegatesByCountry.set(d.country, list);
  }

  const rows: ScheduleRow[] = [];
  const taken = new Map<string, string>();
  input.meetings.forEach((m, index) => {
    const label = `Row ${index + 1} (${m.organisation}, ${m.country}, ${m.start})`;
    const country = countryByName.get(m.country);
    const [, date, time] = LOCAL_TIME.exec(m.start) ?? [];
    const startsAt = uaeTime(date, time);
    const endsAt = new Date(startsAt.getTime() + m.minutes * 60_000);

    let contactName = m.contactName ?? "";
    let contactEmail = m.contactEmail ?? "";
    let contactRole = m.contactRole ?? "";
    let projectTitles = m.projects ?? [];
    let requestedStarts: Date[] = [];

    if (m.signupId) {
      const s = signupById.get(m.signupId);
      if (!s) {
        problems.push(`${label}: sign-up ${m.signupId} not found.`);
      } else {
        if (country && s.countryId !== country.id)
          problems.push(`${label}: the sign-up is for another country.`);
        if (s.status !== MeetingSignupStatus.ACTIVE)
          problems.push(`${label}: the sign-up was withdrawn.`);
        contactName = m.contactName ?? s.contactName;
        contactEmail = m.contactEmail ?? s.contactEmail;
        contactRole = m.contactRole ?? s.role;
        projectTitles = m.projects ?? s.projects.map((p) => p.project.title);
        requestedStarts = [...s.slotStarts].sort(
          (a, b) => a.getTime() - b.getTime(),
        );
      }
    } else if (!m.contactName || !m.contactEmail) {
      problems.push(
        `${label}: without a sign-up, give contactName and contactEmail.`,
      );
    }

    if (country && m.projects) {
      const titles = new Set(
        projects.filter((p) => p.countryId === country.id).map((p) => p.title),
      );
      for (const title of m.projects) {
        if (!titles.has(title))
          problems.push(
            `${label}: project "${title}" is not a ${m.country} project.`,
          );
      }
    }

    contactEmail = contactEmail.trim().toLowerCase();

    const extraContacts: ExtraContact[] = [];
    const addExtra = (name: string, email: string, role: string) => {
      const address = email.trim().toLowerCase();
      if (
        address === contactEmail ||
        extraContacts.some((c) => c.email === address)
      )
        return;
      extraContacts.push({ name, email: address, role });
    };
    for (const id of m.extraSignupIds) {
      const s = signupById.get(id);
      if (!s) {
        problems.push(`${label}: extra sign-up ${id} not found.`);
        continue;
      }
      if (country && s.countryId !== country.id)
        problems.push(`${label}: extra sign-up ${id} is for another country.`);
      if (s.status !== MeetingSignupStatus.ACTIVE)
        problems.push(`${label}: extra sign-up ${id} was withdrawn.`);
      addExtra(s.contactName, s.contactEmail, s.role);
    }
    for (const c of m.extraContacts) addExtra(c.name, c.email, c.role);

    // A country or a room twice at the same time blocks the import. The same person twice is only a warning: Jacob
    // booked some companies into two countries at once, and they can send two people (Sajid, 5 Dec).
    for (const key of [
      `country|${m.country}|${startsAt.toISOString()}`,
      `room|${m.venue}|${startsAt.toISOString()}`,
    ]) {
      const other = taken.get(key);
      if (other) problems.push(`${label} clashes with ${other}.`);
      else taken.set(key, label);
    }
    for (const email of [contactEmail, ...extraContacts.map((c) => c.email)]) {
      const key = `contact|${email}|${startsAt.toISOString()}`;
      const other = taken.get(key);
      if (other)
        warnings.push(
          `${label}: ${email} is also booked at this time in ${other}.`,
        );
      else taken.set(key, label);
    }

    const delegates = delegatesByCountry.get(m.country) ?? [];
    rows.push({
      country: m.country,
      organisation: m.organisation,
      signupId: m.signupId ?? null,
      contactName,
      contactEmail,
      contactRole,
      extraContacts,
      startsAt,
      endsAt,
      venue: m.venue,
      counterproposed: m.counterproposed,
      projectTitles,
      requestedStarts,
      delegates: delegates.length,
      delegatesWithEmail: delegates.filter((d) => d.email).length,
    });
  });

  rows.sort(
    (a, b) =>
      a.organisation.localeCompare(b.organisation) ||
      a.startsAt.getTime() - b.startsAt.getTime(),
  );
  if (!apply || problems.length > 0)
    return { rows, problems, warnings, applied: false };

  await client.$transaction(async (tx) => {
    const sent = await tx.scheduledMeeting.count({
      where: { proposalSentAt: { not: null } },
    });
    if (sent > 0) {
      throw new BilateralError(
        "already_sent",
        "Matching emails have already gone out: change single meetings with move or cancel instead.",
      );
    }
    await tx.scheduledMeeting.deleteMany({});
    await tx.scheduledMeeting.createMany({
      data: rows.map((r) => ({
        countryId: countryByName.get(r.country)!.id,
        signupId: r.signupId,
        organisation: r.organisation,
        contactName: r.contactName,
        contactEmail: r.contactEmail,
        contactRole: r.contactRole,
        extraContacts: r.extraContacts.map((c) => ({ ...c })),
        venue: r.venue,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        counterproposed: r.counterproposed,
        projectTitles: r.projectTitles,
        requestedStarts: r.requestedStarts,
      })),
    });
    const delegateCountryIds = [...delegatesByCountry.keys()].map(
      (name) => countryByName.get(name)!.id,
    );
    await tx.countryDelegate.deleteMany({
      where: { countryId: { in: delegateCountryIds } },
    });
    await tx.countryDelegate.createMany({
      data: [...delegatesByCountry.entries()].flatMap(([name, list]) =>
        list.map((d, i) => ({
          countryId: countryByName.get(name)!.id,
          name: d.name,
          title: d.title,
          email: d.email ? d.email.trim().toLowerCase() : null,
          sortOrder: i,
        })),
      ),
    });
    await writeAudit(
      {
        actorId: null,
        action: BILATERAL_AUDIT.IMPORT,
        entityType: "ScheduledMeeting",
        meta,
        metadata: {
          meetings: rows.length,
          delegates: input.delegates.length,
        },
      },
      tx,
    );
  });
  return { rows, problems, warnings, applied: true };
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

const MEETING_SELECT = {
  id: true,
  countryId: true,
  organisation: true,
  contactName: true,
  contactEmail: true,
  contactRole: true,
  extraContacts: true,
  venue: true,
  startsAt: true,
  endsAt: true,
  counterproposed: true,
  projectTitles: true,
  requestedStarts: true,
  status: true,
  calendarSequence: true,
  proposalSentAt: true,
  acceptedAt: true,
  inviteSentAt: true,
  cancelledAt: true,
  country: {
    select: {
      name: true,
      delegates: {
        select: { name: true, title: true, email: true },
        orderBy: { sortOrder: "asc" as const },
      },
    },
  },
} as const;

async function loadMeeting(client: Client, id: string) {
  return client.scheduledMeeting.findUnique({
    where: { id },
    select: MEETING_SELECT,
  });
}

type LoadedMeeting = NonNullable<Awaited<ReturnType<typeof loadMeeting>>>;

function factsOf(m: LoadedMeeting): BilateralMeetingFacts {
  return {
    countryName: m.country.name,
    organisation: m.organisation,
    contactName: m.contactName,
    contactRole: m.contactRole,
    otherContacts: extraContactsOf(m.extraContacts).map((c) => ({
      name: c.name,
      role: c.role,
    })),
    venue: m.venue,
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    projectTitles: m.projectTitles,
    requestedStarts: m.requestedStarts,
    delegates: m.country.delegates.map((d) => ({
      name: d.name,
      title: d.title,
    })),
  };
}

function baseUrl(): string {
  return appConfig.url.replace(/\/+$/, "");
}

export function acceptUrl(token: string): string {
  return `${baseUrl()}/meetings/accept/${token}`;
}

/** Shown in preview copies instead of a working link. */
export const PREVIEW_TOKEN = "preview";

export function calendarUid(meetingId: string): string {
  let host = "localhost";
  try {
    host = new URL(appConfig.url).hostname;
  } catch {
    // keep localhost
  }
  return `scheduled-meeting-${meetingId}@${host}`;
}

function replyTo(env: Env): string[] | undefined {
  return env.MEETING_REPLY_TO.length ? env.MEETING_REPLY_TO : undefined;
}

// ---------------------------------------------------------------------------
// Review list
// ---------------------------------------------------------------------------

export interface MeetingListRow {
  id: string;
  status: ScheduledMeetingStatus;
  country: string;
  organisation: string;
  contactName: string;
  contactEmail: string;
  extraContacts: ExtraContact[];
  startsAt: Date;
  endsAt: Date;
  venue: string;
  counterproposed: boolean;
  projectTitles: string[];
  requestedStarts: Date[];
  delegates: number;
  delegatesWithEmail: number;
  proposalSentAt: Date | null;
  acceptedAt: Date | null;
  inviteSentAt: Date | null;
}

export async function listScheduledMeetings({
  client = db,
}: { client?: Client } = {}): Promise<MeetingListRow[]> {
  const meetings = await client.scheduledMeeting.findMany({
    select: MEETING_SELECT,
    orderBy: [{ contactEmail: "asc" }, { startsAt: "asc" }],
  });
  return meetings.map((m) => ({
    id: m.id,
    status: m.status,
    country: m.country.name,
    organisation: m.organisation,
    contactName: m.contactName,
    contactEmail: m.contactEmail,
    extraContacts: extraContactsOf(m.extraContacts),
    startsAt: m.startsAt,
    endsAt: m.endsAt,
    venue: m.venue,
    counterproposed: m.counterproposed,
    projectTitles: m.projectTitles,
    requestedStarts: m.requestedStarts,
    delegates: m.country.delegates.length,
    delegatesWithEmail: m.country.delegates.filter((d) => d.email).length,
    proposalSentAt: m.proposalSentAt,
    acceptedAt: m.acceptedAt,
    inviteSentAt: m.inviteSentAt,
  }));
}

// ---------------------------------------------------------------------------
// Matching emails
// ---------------------------------------------------------------------------

export interface ProposalOutcome {
  contactEmail: string;
  meetingIds: string[];
  subject: string;
  text: string;
  /** The email left the server (to the company, or to the preview addresses). */
  sent: boolean;
}

/**
 * One matching email per company contact for the meetings still PROPOSED. Without `apply` or `previewTo` nothing is
 * sent or changed (the texts come back for review). `previewTo` sends each email only to those addresses, with
 * links that open a preview page, and changes nothing. `apply` creates the accept links (a new token per meeting,
 * only its hash stored) and sends to the company, the Summit team in copy. `resend` includes meetings already
 * offered (their earlier links stop working).
 */
export async function sendProposals({
  client = db,
  mailer,
  meta,
  env = getEnv(),
  now = new Date(),
  apply = false,
  previewTo,
  only,
  meetingIds,
  resend = false,
}: BilateralOptions & {
  apply?: boolean;
  previewTo?: string[];
  /** Contact addresses to limit the run to. */
  only?: string[];
  meetingIds?: string[];
  resend?: boolean;
} = {}): Promise<ProposalOutcome[]> {
  const meetings = await client.scheduledMeeting.findMany({
    where: {
      status: ScheduledMeetingStatus.PROPOSED,
      ...(resend ? {} : { proposalSentAt: null }),
      ...(only?.length
        ? { contactEmail: { in: only.map((e) => e.trim().toLowerCase()) } }
        : {}),
      ...(meetingIds?.length ? { id: { in: meetingIds } } : {}),
    },
    select: MEETING_SELECT,
    orderBy: [{ contactEmail: "asc" }, { startsAt: "asc" }],
  });
  const groups = new Map<string, LoadedMeeting[]>();
  for (const m of meetings) {
    const list = groups.get(m.contactEmail) ?? [];
    list.push(m);
    groups.set(m.contactEmail, list);
  }

  const outcomes: ProposalOutcome[] = [];
  for (const [contactEmail, group] of groups) {
    const ids = group.map((m) => m.id);
    const tokens = new Map<string, string>();
    if (apply && !previewTo) {
      for (const m of group) {
        const token = generateMeetingAcceptToken();
        await client.scheduledMeeting.update({
          where: { id: m.id },
          data: { acceptTokenHash: hashMeetingAcceptToken(token) },
        });
        tokens.set(m.id, token);
      }
    }
    // Further people on any of these meetings are copied in, and the email greets the company's team (Sajid, 5 Dec).
    const extras = new Map<string, ExtraContact>();
    for (const m of group) {
      for (const c of extraContactsOf(m.extraContacts)) {
        if (c.email !== contactEmail && !extras.has(c.email))
          extras.set(c.email, c);
      }
    }
    const content = proposalEmail({
      contactName: extras.size
        ? `${group[0].organisation} team`
        : group[0].contactName,
      meetings: group.map((m) => ({
        ...factsOf(m),
        acceptUrl: acceptUrl(tokens.get(m.id) ?? PREVIEW_TOKEN),
      })),
    });

    let sent = false;
    if (previewTo?.length) {
      sent = await sendMail(
        "bilateral_proposal_preview",
        {
          to: previewTo,
          replyTo: replyTo(env),
          subject: `[Preview for ${contactEmail}] ${content.subject}`,
          text: content.text,
          html: content.html,
        },
        { mailer, meta, entityType: "ScheduledMeeting", entityId: ids[0] },
      );
    } else if (apply) {
      sent = await sendMail(
        "bilateral_proposal",
        {
          to: [contactEmail],
          cc: [
            ...new Set([
              ...extras.keys(),
              ...env.MEETING_CC.map((a) => a.toLowerCase()),
            ]),
          ].filter((a) => a !== contactEmail),
          replyTo: replyTo(env),
          subject: content.subject,
          text: content.text,
          html: content.html,
        },
        { mailer, meta, entityType: "ScheduledMeeting", entityId: ids[0] },
      );
      if (sent) {
        await client.scheduledMeeting.updateMany({
          where: { id: { in: ids } },
          data: { proposalSentAt: now },
        });
        await writeAudit({
          actorId: null,
          action: BILATERAL_AUDIT.PROPOSAL_SENT,
          entityType: "ScheduledMeeting",
          entityId: ids[0],
          meta,
          metadata: { meetings: ids.length, resend },
        });
      }
    }
    outcomes.push({
      contactEmail,
      meetingIds: ids,
      subject: content.subject,
      text: content.text,
      sent,
    });
  }
  return outcomes;
}

// ---------------------------------------------------------------------------
// Calendar invitation
// ---------------------------------------------------------------------------

/**
 * Sends the calendar invitation (REQUEST) or cancellation (CANCEL) for one meeting to the company contact and the
 * country's delegates who have an email address, the Summit team in copy and on the invitation as optional
 * attendees. Organiser: the Summit mailbox. Never throws on a mail failure.
 */
export async function sendMeetingInvite(
  meetingId: string,
  kind: "confirmed" | "update" | "cancel",
  {
    client = db,
    mailer,
    meta,
    env = getEnv(),
    now = new Date(),
  }: BilateralOptions = {},
): Promise<boolean> {
  const m = await loadMeeting(client, meetingId);
  if (!m) throw new BilateralError("not_found", "Meeting not found.");
  const facts = factsOf(m);

  const required: IcsAttendee[] = [
    { name: m.contactName, email: m.contactEmail },
    ...extraContactsOf(m.extraContacts).map((c) => ({
      name: c.name,
      email: c.email,
    })),
    ...m.country.delegates.flatMap((d) =>
      d.email ? [{ name: d.name, email: d.email }] : [],
    ),
  ];
  const seen = new Set<string>();
  const attendees: IcsAttendee[] = [];
  for (const a of [
    ...required,
    ...env.MEETING_CC.map((email) => ({ name: email, email, optional: true })),
  ]) {
    const key = a.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    attendees.push(a);
  }
  const to = attendees.filter((a) => !a.optional).map((a) => a.email);
  const cc = attendees.filter((a) => a.optional).map((a) => a.email);

  const method = kind === "cancel" ? "CANCEL" : "REQUEST";
  const ics = buildIcs({
    method,
    uid: calendarUid(m.id),
    sequence: m.calendarSequence,
    stamp: now,
    start: m.startsAt,
    end: m.endsAt,
    summary: inviteSummary(facts),
    description: inviteDescription(facts),
    location: m.venue,
    organizer: {
      name: env.MAIL_FROM_NAME ?? appConfig.summit.name,
      email: env.MAIL_FROM ?? "no-reply@localhost",
    },
    attendees,
  });
  const content = inviteEmail(facts, kind);
  const sent = await sendMail(
    "bilateral_invite",
    {
      to,
      cc,
      replyTo: replyTo(env),
      subject: content.subject,
      text: content.text,
      html: content.html,
      calendar: { method, content: ics },
    },
    { mailer, meta, entityType: "ScheduledMeeting", entityId: m.id },
  );
  if (sent && kind !== "cancel") {
    await client.scheduledMeeting.update({
      where: { id: m.id },
      data: { inviteSentAt: now },
    });
  }
  await writeAudit({
    actorId: null,
    action: BILATERAL_AUDIT.INVITE_SENT,
    entityType: "ScheduledMeeting",
    entityId: m.id,
    meta,
    metadata: {
      kind,
      sequence: m.calendarSequence,
      recipients: to.length + cc.length,
      sent,
    },
  });
  return sent;
}

// ---------------------------------------------------------------------------
// Accept page
// ---------------------------------------------------------------------------

export type AcceptState =
  "open" | "accepted" | "cancelled" | "not_found" | "preview";

export interface AcceptView {
  state: AcceptState;
  meeting: BilateralMeetingFacts | null;
  /** The invitation has gone out (accepted meetings). */
  invited: boolean;
}

const NOT_FOUND: AcceptView = {
  state: "not_found",
  meeting: null,
  invited: false,
};

function viewOf(m: LoadedMeeting): AcceptView {
  const state: AcceptState =
    m.status === ScheduledMeetingStatus.CANCELLED
      ? "cancelled"
      : m.status === ScheduledMeetingStatus.ACCEPTED
        ? "accepted"
        : "open";
  return {
    state,
    meeting: state === "cancelled" ? null : factsOf(m),
    invited: m.inviteSentAt !== null,
  };
}

/** What the accept link shows: this one meeting only. Every opening of a valid link is audited. */
export async function openAcceptLink(
  token: string,
  { client = db, meta }: BilateralOptions = {},
): Promise<AcceptView> {
  if (token === PREVIEW_TOKEN)
    return { state: "preview", meeting: null, invited: false };
  const id = await resolveMeetingAcceptToken(token, { client });
  if (!id) return NOT_FOUND;
  const m = await loadMeeting(client, id);
  if (!m) return NOT_FOUND;
  await writeAudit({
    actorId: null,
    action: BILATERAL_AUDIT.VIEW,
    entityType: "ScheduledMeeting",
    entityId: id,
    meta,
  });
  return viewOf(m);
}

/**
 * The company accepts through its link. Only a PROPOSED meeting changes (a second click, a cancelled meeting or a
 * stale link change nothing). After the change is saved: the calendar invitation, then a note to the Summit
 * mailbox.
 */
export async function acceptMeetingByToken(
  token: string,
  options: BilateralOptions = {},
): Promise<AcceptView> {
  const { client = db } = options;
  if (token === PREVIEW_TOKEN)
    return { state: "preview", meeting: null, invited: false };
  const id = await resolveMeetingAcceptToken(token, { client });
  if (!id) return NOT_FOUND;
  return acceptMeeting(id, options);
}

/** Accepts one meeting (link, or the Summit team for a company that accepted by email). */
export async function acceptMeeting(
  meetingId: string,
  options: BilateralOptions & { via?: "link" | "team" } = {},
): Promise<AcceptView> {
  const { client = db, meta, now = new Date(), via = "link" } = options;
  const changed = await client.$transaction(async (tx) => {
    const result = await tx.scheduledMeeting.updateMany({
      where: { id: meetingId, status: ScheduledMeetingStatus.PROPOSED },
      data: { status: ScheduledMeetingStatus.ACCEPTED, acceptedAt: now },
    });
    if (result.count === 1) {
      await writeAudit(
        {
          actorId: null,
          action: BILATERAL_AUDIT.ACCEPT,
          entityType: "ScheduledMeeting",
          entityId: meetingId,
          meta,
          metadata: { via },
        },
        tx,
      );
    }
    return result.count === 1;
  });
  if (changed) {
    await sendMeetingInvite(meetingId, "confirmed", options);
    const m = await loadMeeting(client, meetingId);
    if (m) {
      await notifySummitTeam(
        "bilateral_accepted",
        acceptedNotice(factsOf(m), m.id, now),
        {
          mailer: options.mailer,
          meta,
          entityType: "ScheduledMeeting",
          entityId: m.id,
          recipients: options.env?.ADMIN_NOTIFY_EMAIL,
        },
      );
    }
  }
  const m = await loadMeeting(client, meetingId);
  return m ? viewOf(m) : NOT_FOUND;
}

// ---------------------------------------------------------------------------
// Changes by hand (Summit team)
// ---------------------------------------------------------------------------

/**
 * Moves a meeting to another time or venue. An accepted meeting gets an updated invitation; a meeting already
 * offered but not accepted gets a new matching email for that meeting (with a new link).
 */
export async function moveMeeting(
  meetingId: string,
  change: { start?: string; minutes?: number; venue?: string },
  options: BilateralOptions = {},
): Promise<void> {
  const { client = db, meta } = options;
  const m = await loadMeeting(client, meetingId);
  if (!m) throw new BilateralError("not_found", "Meeting not found.");
  if (m.status === ScheduledMeetingStatus.CANCELLED)
    throw new BilateralError("invalid", "The meeting is cancelled.");
  let startsAt = m.startsAt;
  if (change.start) {
    const match = LOCAL_TIME.exec(change.start);
    if (!match)
      throw new BilateralError(
        "invalid",
        "Use UAE local time, e.g. 2026-12-08T10:00.",
      );
    startsAt = uaeTime(match[1], match[2]);
  }
  const minutes =
    change.minutes ?? (m.endsAt.getTime() - m.startsAt.getTime()) / 60_000;
  const endsAt = new Date(startsAt.getTime() + minutes * 60_000);
  const venue = change.venue?.trim() || m.venue;
  await client.$transaction(async (tx) => {
    await tx.scheduledMeeting.update({
      where: { id: meetingId },
      data: {
        startsAt,
        endsAt,
        venue,
        counterproposed: true,
        calendarSequence: { increment: 1 },
      },
    });
    await writeAudit(
      {
        actorId: null,
        action: BILATERAL_AUDIT.MOVE,
        entityType: "ScheduledMeeting",
        entityId: meetingId,
        meta,
        metadata: {
          from: m.startsAt.toISOString(),
          to: startsAt.toISOString(),
          venue,
        },
      },
      tx,
    );
  });
  if (m.status === ScheduledMeetingStatus.ACCEPTED && m.inviteSentAt) {
    await sendMeetingInvite(meetingId, "update", options);
  } else if (m.status === ScheduledMeetingStatus.PROPOSED && m.proposalSentAt) {
    await sendProposals({
      ...options,
      apply: true,
      resend: true,
      meetingIds: [meetingId],
    });
  }
}

/** Cancels a meeting; anyone already invited gets a cancellation that removes it from their calendar. */
export async function cancelMeeting(
  meetingId: string,
  options: BilateralOptions = {},
): Promise<void> {
  const { client = db, meta, now = new Date() } = options;
  const m = await loadMeeting(client, meetingId);
  if (!m) throw new BilateralError("not_found", "Meeting not found.");
  if (m.status === ScheduledMeetingStatus.CANCELLED) return;
  await client.$transaction(async (tx) => {
    await tx.scheduledMeeting.update({
      where: { id: meetingId },
      data: {
        status: ScheduledMeetingStatus.CANCELLED,
        cancelledAt: now,
        calendarSequence: { increment: 1 },
      },
    });
    await writeAudit(
      {
        actorId: null,
        action: BILATERAL_AUDIT.CANCEL,
        entityType: "ScheduledMeeting",
        entityId: meetingId,
        meta,
      },
      tx,
    );
  });
  if (m.inviteSentAt) await sendMeetingInvite(meetingId, "cancel", options);
}
