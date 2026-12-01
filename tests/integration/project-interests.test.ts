// 2 Dec (WBG, Jacob Kim): expressions of interest and virtual-only projects, against real PostgreSQL. An investor
// registers interest in one published project, without a meeting time (one per investor and project, no deadline).
// On a virtual-only project that is the only option: no sign-up sheet, and the project is never offered as a
// project of interest on the country's sign-up. Countries and their coordinators see their own countries'
// expressions of interest only, investors their own only; only admins switch a project to virtual-only. Every
// change is audited and emailed to the Summit mailbox and the country, never to a coordinator alone.

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  MembershipRole,
  ProjectStatus,
  UserRole,
} from "@/generated/prisma/enums";
import type { Viewer } from "@/lib/authz";
import { db } from "@/lib/db";
import { MemoryMailer } from "@/lib/mail";
import {
  exportInterestsCsv,
  getInterestPanel,
  INTEREST_AUDIT,
  InterestError,
  type InterestInput,
  listCountryInterests,
  listMyInterests,
  saveInterest,
  setProjectVirtualOnly,
  withdrawInterest,
} from "@/lib/meetings/interests";
import { uaeTime } from "@/lib/meetings/schedule";
import {
  getSignupPanel,
  importMeetingBlocks,
  saveSignup,
  SignupError,
} from "@/lib/meetings/signups";
import { cleanUp, createUser, viewerFor } from "./helpers";

const C = { a: "it-ei-a", b: "it-ei-b" } as const;
const P = {
  a1: "it-ei-p-a1",
  aVirtual: "it-ei-p-a2",
  aDraft: "it-ei-p-a3",
  b1: "it-ei-p-b1",
} as const;
const BEFORE = new Date("2026-12-02T08:00:00Z");
const summit = ["summit@it.example"];

type Key = "admin" | "focalA" | "focalB" | "coordA" | "i1" | "i2";
const v = {} as Record<Key, Viewer>;
const R: Record<string, string> = {};

const values = (name = "Ivy Investor"): InterestInput => ({
  contactName: name,
  contactEmail: `${name.toLowerCase().replace(/\s+/g, ".")}@it.example`,
  organisation: "Fictional Fund",
  role: "Partner",
  note: "Happy to meet online.",
});

async function refusal(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof InterestError || error instanceof SignupError) {
      return error.code === "invalid"
        ? `invalid:${Object.keys(error.fieldErrors).sort().join(",")}`
        : error.code;
    }
    throw error;
  }
  return "allowed";
}

beforeAll(async () => {
  await cleanUp();
  await db.country.createMany({
    data: [
      { id: C.a, name: "IT Interest A", iso3: "XEA" },
      { id: C.b, name: "IT Interest B", iso3: "XEB" },
    ],
  });
  await db.project.createMany({
    data: [
      [P.a1, C.a, ProjectStatus.PUBLISHED],
      [P.aVirtual, C.a, ProjectStatus.PUBLISHED],
      [P.aDraft, C.a, ProjectStatus.DRAFT],
      [P.b1, C.b, ProjectStatus.PUBLISHED],
    ].map(([id, countryId, status]) => ({
      id,
      countryId,
      status: status as ProjectStatus,
      title: `IT Interest project ${id}`,
      sector: "Water supply",
      publishedAt: status === ProjectStatus.PUBLISHED ? BEFORE : null,
    })),
  });
  const make = async (
    key: Key,
    role: UserRole,
    membershipRole?: MembershipRole,
    countryId?: string,
  ) => {
    const u = await createUser({
      role,
      membershipRole,
      countryId,
      termsAccepted: true,
      mfaEnabled: true,
    });
    v[key] = (await viewerFor(u.id))!;
  };
  await make("admin", UserRole.SUMMIT_ADMIN);
  await make("focalA", UserRole.COUNTRY, MembershipRole.FOCAL_POINT, C.a);
  await make("focalB", UserRole.COUNTRY, MembershipRole.FOCAL_POINT, C.b);
  await make("coordA", UserRole.WBG_COORDINATOR, MembershipRole.MEMBER, C.a);
  await make("i1", UserRole.INVESTOR);
  await make("i2", UserRole.INVESTOR);
  await db.countryContact.createMany({
    data: [
      {
        countryId: C.a,
        name: "Focal A",
        email: "ei-focal-a@it.example",
        role: "FOCAL_POINT",
      },
      {
        countryId: C.a,
        name: "WB lead A",
        email: "ei-wb-a@it.example",
        role: "WBG_COORDINATOR",
      },
      {
        countryId: C.b,
        name: "WB lead B",
        email: "ei-wb-b@it.example",
        role: "WBG_COORDINATOR",
      },
    ],
  });
  await importMeetingBlocks(v.admin, "XEA, 2026-12-08, 09:00, 10:00, 1");
});

afterAll(async () => {
  await cleanUp();
});

describe("virtual-only projects", () => {
  it("lets only admins switch a project to virtual meetings only, and audits it", async () => {
    for (const key of ["focalA", "coordA", "i1"] as const) {
      expect(
        await refusal(setProjectVirtualOnly(v[key], P.aVirtual, true)),
        key,
      ).toBe("forbidden");
    }
    await setProjectVirtualOnly(v.admin, P.aVirtual, true);
    expect(
      (await db.project.findUniqueOrThrow({ where: { id: P.aVirtual } }))
        .virtualOnly,
    ).toBe(true);
    // Saving the same setting again changes nothing and writes no second event.
    await setProjectVirtualOnly(v.admin, P.aVirtual, true);
    expect(
      await db.auditEvent.count({
        where: { action: INTEREST_AUDIT.VIRTUAL_ONLY, entityId: P.aVirtual },
      }),
    ).toBe(1);
  });

  it("offers no meeting times on a virtual-only project, and never as a project of interest", async () => {
    expect(await getSignupPanel(v.i1, P.aVirtual, { now: BEFORE })).toBeNull();
    const panel = await getSignupPanel(v.i1, P.a1, { now: BEFORE });
    expect(panel?.projects.map((p) => p.id)).toEqual([P.a1]);
    const start = uaeTime("2026-12-08", "09:00").toISOString();
    const signup = {
      ...values(),
      slotStarts: [start],
      projectIds: [] as string[],
    };
    expect(
      await refusal(saveSignup(v.i1, P.aVirtual, signup, { now: BEFORE })),
    ).toBe("not_found");
    expect(
      await refusal(
        saveSignup(
          v.i1,
          P.a1,
          { ...signup, projectIds: [P.a1, P.aVirtual] },
          { now: BEFORE },
        ),
      ),
    ).toBe("invalid:projects");
  });

  it("still offers the interest box on a virtual-only project", async () => {
    const panel = await getInterestPanel(v.i1, P.aVirtual);
    expect(panel).toMatchObject({ virtualOnly: true, interest: null });
  });
});

describe("registering interest", () => {
  it("stores one expression of interest per investor and project, and emails the Summit mailbox and the country", async () => {
    const mailer = new MemoryMailer();
    const opts = { mailer, summitRecipients: summit, notifyCountries: true };
    const { id, created } = await saveInterest(
      v.i1,
      P.aVirtual,
      values(),
      opts,
    );
    expect(created).toBe(true);
    R.i1 = id;
    const again = await saveInterest(
      v.i1,
      P.aVirtual,
      { ...values(), note: "Any weekday works." },
      opts,
    );
    expect(again).toEqual({ id, created: false });
    expect(
      await db.projectInterest.count({ where: { requesterId: v.i1.id } }),
    ).toBe(1);
    const [toSummit, toCountry] = mailer.sent;
    expect(toSummit.to).toEqual(summit);
    expect(toSummit.subject).toBe(
      `New expression of interest: IT Interest project ${P.aVirtual} (IT Interest A)`,
    );
    expect(toSummit.text).toContain("ivy.investor@it.example");
    expect(toSummit.text).toContain("virtual meetings only");
    expect(toCountry.to).toEqual(["ei-focal-a@it.example"]);
    expect(toCountry.cc).toEqual(["ei-wb-a@it.example"]);
    expect(toCountry.text).not.toContain("ivy.investor@it.example");
    expect(mailer.sent.map((m) => m.subject)[2]).toContain(
      "Expression of interest changed",
    );
    expect(
      await db.auditEvent.findMany({
        where: { entityId: id, action: { startsWith: "project_interest." } },
        select: { action: true },
        orderBy: { at: "asc" },
      }),
    ).toEqual([
      { action: INTEREST_AUDIT.CREATE },
      { action: INTEREST_AUDIT.UPDATE },
    ]);
  });

  it("works on ordinary projects too, alongside meeting times; other investors are never blocked", async () => {
    const { id } = await saveInterest(v.i2, P.aVirtual, values("Bo Second"), {
      mailer: new MemoryMailer(),
      summitRecipients: summit,
    });
    R.i2 = id;
    const b = await saveInterest(v.i2, P.b1, values("Bo Second"), {
      mailer: new MemoryMailer(),
      summitRecipients: summit,
    });
    R.i2b = b.id;
    expect(
      await db.projectInterest.count({ where: { id: { in: [id, b.id] } } }),
    ).toBe(2);
  });

  it("never emails a coordinator alone", async () => {
    const mailer = new MemoryMailer();
    await saveInterest(v.i1, P.b1, values(), {
      mailer,
      summitRecipients: summit,
      notifyCountries: true,
    });
    expect(mailer.sent.map((m) => m.to)).toEqual([summit]);
  });

  it("refuses drafts, other roles and invalid details, and sends nothing", async () => {
    const mailer = new MemoryMailer();
    const opts = { mailer, summitRecipients: summit };
    expect(await refusal(saveInterest(v.i1, P.aDraft, values(), opts))).toBe(
      "not_found",
    );
    for (const key of ["admin", "focalA", "coordA"] as const) {
      expect(
        await refusal(saveInterest(v[key], P.a1, values(), opts)),
        key,
      ).toBe("not_found");
    }
    expect(
      await refusal(
        saveInterest(v.i1, P.a1, { ...values(), contactEmail: "nope" }, opts),
      ),
    ).toBe("invalid:contactEmail");
    expect(mailer.sent).toEqual([]);
  });
});

describe("who sees which expressions of interest", () => {
  it("shows countries and coordinators their own countries' expressions of interest only", async () => {
    const a = (await listCountryInterests(v.focalA)).map((r) => r.id).sort();
    expect(a).toEqual([R.i1, R.i2].sort());
    expect(
      (await listCountryInterests(v.coordA)).map((r) => r.id).sort(),
    ).toEqual(a);
    const b = (await listCountryInterests(v.focalB)).map((r) => r.id);
    expect(b).toContain(R.i2b);
    expect(b).not.toContain(R.i1);
    // Narrowing to another country's id never widens anything.
    expect(
      (await listCountryInterests(v.focalB, { countryId: C.a })).length,
    ).toBe(0);
  });

  it("shows an investor only their own, and no country list or CSV", async () => {
    expect((await listMyInterests(v.i2)).map((r) => r.id).sort()).toEqual(
      [R.i2, R.i2b].sort(),
    );
    expect(await listCountryInterests(v.i1)).toEqual([]);
    expect(await refusal(exportInterestsCsv(v.i1))).toBe("forbidden");
  });

  it("exports the country's expressions of interest only, and audits the export", async () => {
    const { csv, count } = await exportInterestsCsv(v.focalA);
    expect(count).toBe(2);
    expect(csv).toContain(`IT Interest project ${P.aVirtual}`);
    expect(csv).not.toContain("IT Interest B");
    expect(
      await db.auditEvent.count({
        where: { action: INTEREST_AUDIT.EXPORT, actorId: v.focalA.id },
      }),
    ).toBe(1);
  });

  it("lets only the investor withdraw, and registering again reuses the same row", async () => {
    expect(await refusal(withdrawInterest(v.i2, R.i1))).toBe("not_found");
    expect(await refusal(withdrawInterest(v.focalA, R.i1))).toBe("forbidden");
    const mailer = new MemoryMailer();
    await withdrawInterest(v.i1, R.i1, { mailer, summitRecipients: summit });
    expect(
      (await db.projectInterest.findUniqueOrThrow({ where: { id: R.i1 } }))
        .status,
    ).toBe("WITHDRAWN");
    expect(mailer.sent[0].subject).toContain(
      "Expression of interest withdrawn",
    );
    const again = await saveInterest(v.i1, P.aVirtual, values(), {
      mailer,
      summitRecipients: summit,
    });
    expect(again).toEqual({ id: R.i1, created: false });
    expect(mailer.sent.map((m) => m.subject)).toContainEqual(
      expect.stringMatching(/^New expression of interest/),
    );
  });
});
