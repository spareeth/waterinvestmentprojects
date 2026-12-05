// 5 Dec (WBG, Jacob Kim): matched bilateral meetings against real PostgreSQL. The schedule is checked against the
// portal before it is saved; one matching email per company contact carries one accept link per meeting (only the
// hash stored). A link opens and accepts its own meeting only, never another company's or another country's.
// Accepting sends the calendar invitation to the company and that country's delegates with the Summit team in copy;
// moves and cancellations update the same calendar entry. Every step is audited.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MeetingSignupStatus,
  ProjectStatus,
  ScheduledMeetingStatus,
} from "@/generated/prisma/enums";
import { hashMeetingAcceptToken } from "@/lib/authz";
import { db } from "@/lib/db";
import { MemoryMailer } from "@/lib/mail";
import {
  acceptMeetingByToken,
  BILATERAL_AUDIT,
  BilateralError,
  cancelMeeting,
  importSchedule,
  moveMeeting,
  openAcceptLink,
  type ScheduleInput,
  sendProposals,
} from "@/lib/meetings/bilateral";
import { uaeTime } from "@/lib/meetings/schedule";
import { cleanUp, createUser, testEnv } from "./helpers";

const C = { a: "it-bm-a", b: "it-bm-b" } as const;
const NAME = { a: "IT Bilateral A", b: "IT Bilateral B" } as const;
const meta = { ip: "198.51.100.9", userAgent: "integration-test" };
const env = testEnv({
  MAIL_FROM: "summit@it.example",
  MEETING_CC: "team@it.example",
  MEETING_REPLY_TO: "coordinator@it.example,summit@it.example",
  ADMIN_NOTIFY_EMAIL: "summit@it.example",
});
const S: Record<string, string> = {};

function schedule(overrides: Partial<ScheduleInput> = {}): ScheduleInput {
  return {
    meetings: [
      {
        country: NAME.a,
        organisation: "Fund One",
        signupId: S.ivyA,
        start: "2026-12-08T10:00",
        venue: "IT Room X",
      },
      {
        country: NAME.b,
        organisation: "Fund One",
        signupId: S.ivyB,
        start: "2026-12-09T12:00",
        venue: "IT Room Y",
        counterproposed: true,
      },
      {
        country: NAME.a,
        organisation: "Fund Two",
        signupId: S.otto,
        start: "2026-12-08T10:30",
        venue: "IT Room X",
      },
      {
        country: NAME.a,
        organisation: "Bank Without Sign-up",
        contactName: "Cara Contact",
        contactEmail: "Cara@it.example",
        contactRole: "Director",
        // A second sign-up of a colleague and a person typed in, combined into this meeting.
        extraSignupIds: [S.otto],
        extraContacts: [
          { name: "Carl Colleague", email: "Carl@it.example", role: "Analyst" },
        ],
        start: "2026-12-09T09:00",
        venue: "IT Hotel",
        projects: ["IT A2"],
      },
    ],
    delegates: [
      {
        country: NAME.a,
        name: "Dana Delegate",
        title: "Secretary General",
        email: "dana@it.example",
      },
      { country: NAME.a, name: "Sam Minister", title: "Minister" },
      {
        country: NAME.b,
        name: "Bo Delegate",
        title: "Head of PPP",
        email: "bo@it.example",
      },
    ],
    ...overrides,
  };
}

function tokensIn(text: string): string[] {
  return [...text.matchAll(/meetings\/accept\/([A-Za-z0-9_-]{43})/g)].map(
    (m) => m[1],
  );
}

beforeAll(async () => {
  await cleanUp();
  // The schedule replaces every scheduled meeting: start from none (the local demo has no real ones).
  await db.scheduledMeeting.deleteMany({});
  await db.country.createMany({
    data: [
      { id: C.a, name: NAME.a, iso3: "XBA" },
      { id: C.b, name: NAME.b, iso3: "XBB" },
    ],
  });
  await db.project.createMany({
    data: [
      { id: "it-bm-p-a1", countryId: C.a, title: "IT A1" },
      { id: "it-bm-p-a2", countryId: C.a, title: "IT A2" },
      { id: "it-bm-p-b1", countryId: C.b, title: "IT B1" },
    ].map((p) => ({ ...p, sector: "Water", status: ProjectStatus.PUBLISHED })),
  });
  const ivy = await createUser({});
  const otto = await createUser({});
  const signup = (
    countryId: string,
    requesterId: string,
    contactName: string,
    projectId: string,
    starts: Date[],
    status: MeetingSignupStatus = MeetingSignupStatus.ACTIVE,
  ) =>
    db.meetingSignup.create({
      data: {
        countryId,
        requesterId,
        contactName,
        contactEmail: `${contactName.split(" ")[0].toLowerCase()}@it.example`,
        organisation: "Fund",
        role: "Partner",
        slotStarts: starts,
        status,
        projects: { create: [{ projectId }] },
      },
      select: { id: true },
    });
  S.ivyA = (
    await signup(C.a, ivy.id, "Ivy Investor", "it-bm-p-a1", [
      uaeTime("2026-12-08", "10:00"),
    ])
  ).id;
  S.ivyB = (
    await signup(C.b, ivy.id, "Ivy Investor", "it-bm-p-b1", [
      uaeTime("2026-12-09", "14:00"),
    ])
  ).id;
  S.otto = (
    await signup(C.a, otto.id, "Otto Owner", "it-bm-p-a1", [
      uaeTime("2026-12-08", "10:30"),
    ])
  ).id;
  const withdrawn = await createUser({});
  S.gone = (
    await signup(
      C.b,
      withdrawn.id,
      "Gail Gone",
      "it-bm-p-b1",
      [],
      MeetingSignupStatus.WITHDRAWN,
    )
  ).id;
});

afterAll(async () => {
  await db.scheduledMeeting.deleteMany({
    where: { countryId: { in: [C.a, C.b] } },
  });
  await cleanUp();
});

describe("importSchedule", () => {
  it("reports every problem and saves nothing", async () => {
    const bad = schedule({
      meetings: [
        // A sign-up used for the wrong country.
        {
          country: NAME.b,
          organisation: "Fund One",
          signupId: S.ivyA,
          start: "2026-12-08T11:00",
          venue: "IT Room Y",
        },
        // A withdrawn sign-up.
        {
          country: NAME.b,
          organisation: "Gone",
          signupId: S.gone,
          start: "2026-12-08T12:00",
          venue: "IT Room Y",
        },
        // No sign-up and no contact.
        {
          country: NAME.a,
          organisation: "Nobody",
          start: "2026-12-08T13:00",
          venue: "IT Room X",
        },
        // Another country's project.
        {
          country: NAME.a,
          organisation: "Fund Two",
          signupId: S.otto,
          start: "2026-12-08T14:00",
          venue: "IT Room X",
          projects: ["IT B1"],
        },
        // Same country at the same time as the row above.
        {
          country: NAME.a,
          organisation: "Fund One",
          signupId: S.ivyA,
          start: "2026-12-08T14:00",
          venue: "IT Room Z",
        },
        // Extra sign-ups that are missing or for another country.
        {
          country: NAME.a,
          organisation: "Extra",
          contactName: "Eve Extra",
          contactEmail: "eve@it.example",
          extraSignupIds: [S.ivyB, "no-such-signup"],
          start: "2026-12-08T16:00",
          venue: "IT Room X",
        },
        {
          country: "Atlantis",
          organisation: "X",
          contactName: "X",
          contactEmail: "x@it.example",
          start: "2026-12-08T15:00",
          venue: "IT Room X",
        },
      ],
    });
    const result = await importSchedule(bad, { apply: true, meta });
    expect(result.applied).toBe(false);
    const text = result.problems.join("\n");
    expect(text).toMatch(/sign-up is for another country/);
    expect(text).toMatch(/withdrawn/);
    expect(text).toMatch(/give contactName and contactEmail/);
    expect(text).toMatch(/"IT B1" is not a IT Bilateral A project/);
    expect(text).toMatch(/clashes with/);
    expect(text).toMatch(/Country "Atlantis" is not in the portal/);
    expect(text).toMatch(/extra sign-up \S+ is for another country/);
    expect(text).toMatch(/extra sign-up no-such-signup not found/);
    expect(
      await db.scheduledMeeting.count({
        where: { countryId: { in: [C.a, C.b] } },
      }),
    ).toBe(0);
  });

  it("warns, without blocking, when one person has two meetings at the same time", async () => {
    const base = schedule();
    const result = await importSchedule(
      {
        ...base,
        meetings: [
          ...base.meetings,
          // Ivy again, other country and room, at the time of her Country A meeting.
          {
            country: NAME.b,
            organisation: "Fund One",
            contactName: "Ivy Investor",
            contactEmail: "ivy@it.example",
            start: "2026-12-08T10:00",
            venue: "IT Room Y",
          },
        ],
      },
      { meta },
    );
    expect(result.problems).toEqual([]);
    expect(result.warnings).toHaveLength(1);
    expect(result.warnings[0]).toMatch(
      /ivy@it\.example is also booked at this time/,
    );
    expect(await db.scheduledMeeting.count()).toBe(0);
  });

  it("copies contact, projects and requested times from the sign-up", async () => {
    const preview = await importSchedule(schedule(), { meta });
    expect(preview.problems).toEqual([]);
    expect(preview.applied).toBe(false);
    expect(await db.scheduledMeeting.count()).toBe(0);

    const result = await importSchedule(schedule(), { apply: true, meta });
    expect(result.applied).toBe(true);
    const rows = await db.scheduledMeeting.findMany({
      orderBy: { startsAt: "asc" },
    });
    expect(rows).toHaveLength(4);
    const ivyA = rows.find((r) => r.signupId === S.ivyA)!;
    expect(ivyA).toMatchObject({
      contactName: "Ivy Investor",
      contactEmail: "ivy@it.example",
      contactRole: "Partner",
      projectTitles: ["IT A1"],
      status: ScheduledMeetingStatus.PROPOSED,
      acceptTokenHash: null,
    });
    expect(ivyA.startsAt).toEqual(uaeTime("2026-12-08", "10:00"));
    expect(ivyA.endsAt).toEqual(uaeTime("2026-12-08", "10:20"));
    const cara = rows.find((r) => r.signupId === null)!;
    expect(cara.contactEmail).toBe("cara@it.example");
    expect(cara.projectTitles).toEqual(["IT A2"]);
    expect(cara.requestedStarts).toEqual([]);
    expect(cara.extraContacts).toEqual([
      { name: "Otto Owner", email: "otto@it.example", role: "Partner" },
      { name: "Carl Colleague", email: "carl@it.example", role: "Analyst" },
    ]);
    expect(await db.countryDelegate.count({ where: { countryId: C.a } })).toBe(
      2,
    );
    expect(
      await db.auditEvent.count({
        where: {
          action: BILATERAL_AUDIT.IMPORT,
          userAgent: "integration-test",
        },
      }),
    ).toBeGreaterThan(0);
  });
});

describe("matching emails and accept links", () => {
  const mailer = new MemoryMailer();
  const tokens: Record<string, string> = {};

  it("shows the emails without sending or changing anything", async () => {
    const outcomes = await sendProposals({ mailer, env, meta });
    expect(outcomes).toHaveLength(3);
    expect(outcomes.every((o) => !o.sent)).toBe(true);
    expect(mailer.sent).toHaveLength(0);
    expect(
      await db.scheduledMeeting.count({
        where: { acceptTokenHash: { not: null } },
      }),
    ).toBe(0);
  });

  it("sends previews to the given addresses only, with links that accept nothing", async () => {
    const preview = new MemoryMailer();
    const outcomes = await sendProposals({
      mailer: preview,
      env,
      meta,
      previewTo: ["check@it.example"],
    });
    expect(outcomes.every((o) => o.sent)).toBe(true);
    expect(preview.sent).toHaveLength(3);
    for (const m of preview.sent) {
      expect(m.to).toEqual(["check@it.example"]);
      expect(m.cc ?? []).toEqual([]);
      expect(tokensIn(m.text)).toEqual([]);
      expect(m.text).toContain("/meetings/accept/preview");
    }
    expect(
      await db.scheduledMeeting.count({
        where: { proposalSentAt: { not: null } },
      }),
    ).toBe(0);
    expect((await openAcceptLink("preview", { meta })).state).toBe("preview");
  });

  it("sends one email per contact, the team in copy, one link per meeting", async () => {
    const outcomes = await sendProposals({ mailer, env, meta, apply: true });
    expect(outcomes.filter((o) => o.sent)).toHaveLength(3);
    expect(mailer.sent).toHaveLength(3);
    const ivy = mailer.sent.find((m) => m.to[0] === "ivy@it.example")!;
    expect(ivy.cc).toEqual(["team@it.example"]);
    expect(ivy.replyTo).toEqual([
      "coordinator@it.example",
      "summit@it.example",
    ]);
    expect(ivy.html).toContain("Click to accept");
    expect(ivy.text).toContain("Meeting 1: IT Bilateral A");
    expect(ivy.text).toContain("Meeting 2: IT Bilateral B");
    const [first, second] = tokensIn(ivy.text);
    expect(first).not.toBe(second);
    const otto = mailer.sent.find((m) => m.to[0] === "otto@it.example")!;
    const cara = mailer.sent.find((m) => m.to[0] === "cara@it.example")!;
    expect(otto.text).not.toContain("IT Bilateral B");
    expect(cara.text).not.toContain("Requested meeting time");
    // Further people on a meeting are copied in, before the team, and the company's team is greeted.
    expect(cara.text).toContain("Dear Bank Without Sign-up team,");
    expect(ivy.text).toContain("Dear Ivy Investor,");
    expect(cara.cc).toEqual([
      "otto@it.example",
      "carl@it.example",
      "team@it.example",
    ]);

    const byId = await db.scheduledMeeting.findMany({
      select: {
        id: true,
        signupId: true,
        acceptTokenHash: true,
        proposalSentAt: true,
      },
    });
    expect(byId.every((m) => m.proposalSentAt !== null)).toBe(true);
    const meetingFor = (signupId: string | null) =>
      byId.find((m) => m.signupId === signupId)!;
    // Only the hash is stored, and each token belongs to its own meeting.
    expect(meetingFor(S.ivyA).acceptTokenHash).toBe(
      hashMeetingAcceptToken(first),
    );
    expect(meetingFor(S.ivyB).acceptTokenHash).toBe(
      hashMeetingAcceptToken(second),
    );
    expect(byId.some((m) => m.acceptTokenHash === first)).toBe(false);
    tokens.ivyA = first;
    tokens.ivyB = second;
    tokens.otto = tokensIn(otto.text)[0];
    tokens.cara = tokensIn(cara.text)[0];
    expect(
      await db.auditEvent.count({
        where: {
          action: BILATERAL_AUDIT.PROPOSAL_SENT,
          userAgent: "integration-test",
        },
      }),
    ).toBe(3);
  });

  it("refuses a new import once emails have gone out", async () => {
    await expect(
      importSchedule(schedule(), { apply: true, meta }),
    ).rejects.toBeInstanceOf(BilateralError);
  });

  it("opens only the meeting of the token, never another company's or country's", async () => {
    const a = await openAcceptLink(tokens.ivyA, { meta });
    expect(a.state).toBe("open");
    expect(a.meeting?.countryName).toBe(NAME.a);
    expect(a.meeting?.organisation).toBe("Fund One");
    const b = await openAcceptLink(tokens.ivyB, { meta });
    expect(b.meeting?.countryName).toBe(NAME.b);
    expect(b.meeting?.delegates.map((d) => d.name)).toEqual(["Bo Delegate"]);
    expect(
      (await openAcceptLink(tokens.otto, { meta })).meeting?.organisation,
    ).toBe("Fund Two");
    for (const wrong of [
      tokens.ivyA.slice(0, -1) + (tokens.ivyA.endsWith("A") ? "B" : "A"),
      "short",
      hashMeetingAcceptToken(tokens.ivyA),
    ]) {
      expect((await openAcceptLink(wrong, { meta })).state).toBe("not_found");
    }
    // Opening is audited but accepts nothing.
    expect(
      await db.scheduledMeeting.count({
        where: { status: ScheduledMeetingStatus.ACCEPTED },
      }),
    ).toBe(0);
  });

  it("accepts with the button and sends the invitation to that country's delegates", async () => {
    const before = mailer.sent.length;
    const view = await acceptMeetingByToken(tokens.ivyA, { mailer, env, meta });
    expect(view.state).toBe("accepted");
    expect(view.invited).toBe(true);
    const sent = mailer.sent.slice(before);
    const invite = sent.find((m) => m.calendar)!;
    expect(invite.calendar?.method).toBe("REQUEST");
    expect(invite.to).toEqual(["ivy@it.example", "dana@it.example"]);
    expect(invite.cc).toEqual(["team@it.example"]);
    // Another country's delegate is never invited; a delegate without email is named, not invited.
    expect([...invite.to, ...(invite.cc ?? [])]).not.toContain("bo@it.example");
    expect(invite.text).toContain("Sam Minister, Minister");
    const ics = invite.calendar!.content.replace(/\r\n /g, "");
    expect(ics).toContain("DTSTART:20261208T060000Z");
    expect(ics).toContain("SEQUENCE:0");
    expect(ics).toContain("mailto:dana@it.example");
    const notice = sent.find(
      (m) => m.to.includes("summit@it.example") && !m.calendar,
    )!;
    expect(notice.subject).toContain(
      "Meeting accepted: Fund One and IT Bilateral A",
    );

    // The other meetings, including Ivy's second one, are untouched.
    const states = await db.scheduledMeeting.findMany({
      select: { signupId: true, status: true },
    });
    expect(
      states
        .filter((s) => s.status === ScheduledMeetingStatus.ACCEPTED)
        .map((s) => s.signupId),
    ).toEqual([S.ivyA]);

    // A second click changes nothing and sends nothing.
    const count = mailer.sent.length;
    expect(
      (await acceptMeetingByToken(tokens.ivyA, { mailer, env, meta })).state,
    ).toBe("accepted");
    expect(mailer.sent.length).toBe(count);
    expect(
      await db.auditEvent.count({
        where: {
          action: BILATERAL_AUDIT.ACCEPT,
          userAgent: "integration-test",
        },
      }),
    ).toBe(1);
  });

  it("invites every person of the company on a combined meeting", async () => {
    const before = mailer.sent.length;
    const view = await acceptMeetingByToken(tokens.cara, { mailer, env, meta });
    expect(view.state).toBe("accepted");
    const invite = mailer.sent.slice(before).find((m) => m.calendar)!;
    expect(invite.to).toEqual([
      "cara@it.example",
      "otto@it.example",
      "carl@it.example",
      "dana@it.example",
    ]);
    expect(invite.text).toContain("Carl Colleague, Analyst");
    expect(invite.calendar!.content.replace(/\r\n /g, "")).toContain(
      "mailto:carl@it.example",
    );
  });

  it("moves and cancels by hand under the same calendar entry", async () => {
    const meeting = await db.scheduledMeeting.findFirstOrThrow({
      where: { signupId: S.ivyA },
    });
    let count = mailer.sent.length;
    await moveMeeting(
      meeting.id,
      { start: "2026-12-08T11:00" },
      { mailer, env, meta },
    );
    const update = mailer.sent.slice(count).find((m) => m.calendar)!;
    expect(update.subject).toMatch(/^Updated:/);
    const updated = update.calendar!.content.replace(/\r\n /g, "");
    expect(updated).toContain("SEQUENCE:1");
    expect(updated).toContain("DTSTART:20261208T070000Z");
    expect(updated).toContain(`UID:scheduled-meeting-${meeting.id}@`);

    count = mailer.sent.length;
    await cancelMeeting(meeting.id, { mailer, env, meta });
    const cancel = mailer.sent.slice(count).find((m) => m.calendar)!;
    expect(cancel.calendar?.method).toBe("CANCEL");
    expect(cancel.calendar!.content).toContain("SEQUENCE:2");
    expect((await openAcceptLink(tokens.ivyA, { meta })).state).toBe(
      "cancelled",
    );
  });

  it("never accepts a cancelled meeting, and a meeting never invited is cancelled quietly", async () => {
    const otto = await db.scheduledMeeting.findFirstOrThrow({
      where: { signupId: S.otto },
    });
    const count = mailer.sent.length;
    await cancelMeeting(otto.id, { mailer, env, meta });
    expect(mailer.sent.length).toBe(count);
    expect(
      (await acceptMeetingByToken(tokens.otto, { mailer, env, meta })).state,
    ).toBe("cancelled");
    expect(mailer.sent.length).toBe(count);
  });
});
