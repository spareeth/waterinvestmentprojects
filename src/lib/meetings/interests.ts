import "server-only";
import { ProjectInterestStatus } from "@/generated/prisma/enums";
import { type RequestMeta, writeAudit } from "@/lib/audit";
import {
  canExpressInterest,
  canSetVirtualOnly,
  canViewInterestList,
  canWithdrawInterest,
  NO_INTEREST,
  PROJECT_POLICY_SELECT,
  projectInterestWhere,
  type Viewer,
} from "@/lib/authz";
import { db } from "@/lib/db";
import { getEnv } from "@/lib/env";
import { type Mailer, notifySummitTeam, sendMail } from "@/lib/mail";
import { toCsv } from "@/lib/requests/csv";
import {
  parseRequestInput,
  type RequestFormValues,
} from "@/lib/requests/input";
import { countryRecipients } from "@/lib/requests/service";
import {
  countryInterestEmail,
  type SignupMailKind,
  summitInterestNotice,
} from "./signup-emails";

// Expressions of interest (2 Dec, WBG: Jacob Kim). On a virtual-only project (its delegation is not in Abu Dhabi)
// the project page offers only this; on every other project it sits under the meeting times, for investors who
// cannot meet at the Summit. One per investor and project, no deadline. The Summit team relays the list to the
// countries and arranges virtual meetings. Every permission goes through src/lib/authz (interests.ts); every write
// and its AuditEvent share one transaction; emails go out after it commits, as for sign-ups.

export const INTEREST_AUDIT = {
  CREATE: "project_interest.create",
  UPDATE: "project_interest.update",
  WITHDRAW: "project_interest.withdraw",
  LIST: "project_interest.list",
  EXPORT: "project_interest.export",
  VIRTUAL_ONLY: "project.virtual_only",
} as const;

export type InterestErrorCode = "not_found" | "forbidden" | "invalid";

export class InterestError extends Error {
  constructor(
    public readonly code: InterestErrorCode,
    public readonly fieldErrors: Record<string, string> = {},
  ) {
    super(`Expression of interest refused: ${code}`);
    this.name = "InterestError";
  }
}

export const INTEREST_MESSAGES: Record<InterestErrorCode, string> = {
  not_found: "This project could not be found.",
  forbidden: "You do not have permission to do this.",
  invalid: "Check the highlighted fields and try again.",
};

interface Options {
  meta?: RequestMeta;
  now?: Date;
  /** Tests pass a MemoryMailer. */
  mailer?: Mailer;
  /** Email the country's focal points (coordinators in copy). Defaults to SIGNUP_NOTIFY_COUNTRIES (on). */
  notifyCountries?: boolean;
  /** Defaults to ADMIN_NOTIFY_EMAIL. */
  summitRecipients?: string[];
}

/** Summit mailbox always; the country's focal points (coordinators in copy) unless SIGNUP_NOTIFY_COUNTRIES is off. */
async function notifyInterest(
  interestId: string,
  kind: SignupMailKind,
  { meta, mailer, notifyCountries, summitRecipients, now }: Options,
): Promise<void> {
  const row = await db.projectInterest.findUnique({
    where: { id: interestId },
    select: {
      id: true,
      contactName: true,
      contactEmail: true,
      organisation: true,
      role: true,
      note: true,
      updatedAt: true,
      project: {
        select: {
          title: true,
          virtualOnly: true,
          countryId: true,
          country: { select: { name: true } },
        },
      },
    },
  });
  if (!row) return;
  const facts = {
    interestId: row.id,
    projectTitle: row.project.title,
    countryName: row.project.country.name,
    virtualOnly: row.project.virtualOnly,
    investorName: row.contactName,
    investorEmail: row.contactEmail,
    organisation: row.organisation,
    role: row.role,
    note: row.note,
    at: now ?? row.updatedAt,
  };
  const target = {
    entityType: "ProjectInterest",
    entityId: row.id,
    meta,
    mailer,
  };
  await notifySummitTeam(
    "project_interest.summit",
    summitInterestNotice(facts, kind),
    { ...target, recipients: summitRecipients },
  );
  if (!(notifyCountries ?? getEnv().SIGNUP_NOTIFY_COUNTRIES)) return;
  const { to, cc } = await countryRecipients(row.project.countryId);
  // No focal point yet: the Summit mailbox already has the notice; never send the coordinator alone.
  if (to.length === 0) return;
  await sendMail(
    "project_interest.country",
    { to, cc, ...countryInterestEmail(facts, kind) },
    target,
  );
}

async function findPipelineProject(viewer: Viewer, projectId: string) {
  const project = await db.project.findUnique({
    where: { id: projectId },
    select: {
      id: true,
      title: true,
      virtualOnly: true,
      ...PROJECT_POLICY_SELECT,
      country: { select: { name: true, status: true } },
    },
  });
  return project && canExpressInterest(viewer, project) ? project : null;
}

/**
 * The "register your interest" box on a project page: the investor's own expression of interest, if any, and the
 * contact details to prefill. Null for anyone who may not register interest (investors only, on projects in the
 * pipeline).
 */
export async function getInterestPanel(viewer: Viewer, projectId: string) {
  const project = await findPipelineProject(viewer, projectId);
  if (!project) return null;
  const [interest, user] = await Promise.all([
    db.projectInterest.findFirst({
      where: { AND: [projectInterestWhere(viewer), { projectId }] },
      select: {
        id: true,
        status: true,
        contactName: true,
        contactEmail: true,
        organisation: true,
        role: true,
        note: true,
        updatedAt: true,
      },
    }),
    db.user.findUnique({
      where: { id: viewer.id },
      select: { name: true, email: true, organisation: true, jobTitle: true },
    }),
  ]);
  const active =
    interest?.status === ProjectInterestStatus.ACTIVE ? interest : null;
  return {
    projectId,
    projectTitle: project.title,
    countryName: project.country.name,
    virtualOnly: project.virtualOnly,
    interest: active ? { id: active.id, updatedAt: active.updatedAt } : null,
    defaults: {
      contactName: active?.contactName ?? user?.name ?? "",
      contactEmail: active?.contactEmail ?? user?.email ?? "",
      organisation: active?.organisation ?? user?.organisation ?? "",
      role: active?.role ?? user?.jobTitle ?? "",
      note: active?.note ?? "",
    },
  };
}

export type InterestInput = Omit<RequestFormValues, "slot">;

/** Creates or updates the investor's expression of interest in the project (one per investor and project). */
export async function saveInterest(
  viewer: Viewer,
  projectId: string,
  values: InterestInput,
  options: Options = {},
): Promise<{ id: string; created: boolean }> {
  const { meta } = options;
  const parsed = parseRequestInput({ ...values, slot: "" });
  const saved = await db.$transaction(async (tx) => {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { id: true, ...PROJECT_POLICY_SELECT },
    });
    if (!project || !canExpressInterest(viewer, project)) {
      throw new InterestError("not_found");
    }
    if (!parsed.ok) throw new InterestError("invalid", parsed.fieldErrors);
    const contact = parsed.input;
    const existing = await tx.projectInterest.findUnique({
      where: {
        projectId_requesterId: { projectId, requesterId: viewer.id },
      },
      select: { id: true, status: true },
    });
    const data = {
      contactName: contact.contactName,
      contactEmail: contact.contactEmail,
      organisation: contact.organisation,
      role: contact.role,
      note: contact.note,
      status: ProjectInterestStatus.ACTIVE,
    };
    const interest = existing
      ? await tx.projectInterest.update({
          where: { id: existing.id },
          data,
          select: { id: true },
        })
      : await tx.projectInterest.create({
          data: { ...data, projectId, requesterId: viewer.id },
          select: { id: true },
        });
    await writeAudit(
      {
        actorId: viewer.id,
        action: existing ? INTEREST_AUDIT.UPDATE : INTEREST_AUDIT.CREATE,
        entityType: "ProjectInterest",
        entityId: interest.id,
        meta,
        metadata: { projectId, countryId: project.countryId },
      },
      tx,
    );
    return {
      id: interest.id,
      created: !existing,
      // Registering again after withdrawing is news to the country, not a change.
      kind: (existing?.status === ProjectInterestStatus.ACTIVE
        ? "updated"
        : "new") as SignupMailKind,
    };
  });
  await notifyInterest(saved.id, saved.kind, options);
  return { id: saved.id, created: saved.created };
}

/** The investor withdraws their expression of interest. */
export async function withdrawInterest(
  viewer: Viewer,
  interestId: string,
  options: Options = {},
): Promise<void> {
  const { meta } = options;
  await db.$transaction(async (tx) => {
    const interest = await tx.projectInterest.findFirst({
      where: { AND: [projectInterestWhere(viewer), { id: interestId }] },
      select: { id: true, requesterId: true, status: true, projectId: true },
    });
    if (!interest) throw new InterestError("not_found");
    if (!canWithdrawInterest(viewer, interest)) {
      throw new InterestError("forbidden");
    }
    await tx.projectInterest.update({
      where: { id: interest.id },
      data: { status: ProjectInterestStatus.WITHDRAWN },
    });
    await writeAudit(
      {
        actorId: viewer.id,
        action: INTEREST_AUDIT.WITHDRAW,
        entityType: "ProjectInterest",
        entityId: interest.id,
        meta,
        metadata: { projectId: interest.projectId },
      },
      tx,
    );
  });
  await notifyInterest(interestId, "withdrawn", options);
}

const LIST_SELECT = {
  id: true,
  status: true,
  contactName: true,
  contactEmail: true,
  organisation: true,
  role: true,
  note: true,
  createdAt: true,
  updatedAt: true,
  project: {
    select: {
      id: true,
      title: true,
      virtualOnly: true,
      country: { select: { id: true, name: true } },
    },
  },
  requester: { select: { email: true, organisationType: true } },
} as const;

/** The investor's own expressions of interest (My sign-ups). */
export async function listMyInterests(viewer: Viewer) {
  if (viewer.role !== "INVESTOR") return [];
  return db.projectInterest.findMany({
    where: {
      AND: [projectInterestWhere(viewer), { requesterId: viewer.id }],
    },
    orderBy: [
      { status: "asc" },
      { project: { country: { name: "asc" } } },
      { project: { title: "asc" } },
    ],
    select: LIST_SELECT,
  });
}

function listWhere(viewer: Viewer, countryId?: string) {
  if (!canViewInterestList(viewer)) return NO_INTEREST;
  return {
    AND: [
      projectInterestWhere(viewer),
      countryId ? { project: { countryId } } : {},
    ],
  };
}

/**
 * Expressions of interest in the projects of the countries the viewer works for (admins: all), active first.
 * Audited as a list view. Countries and coordinators read only; nobody sees another country's.
 */
export async function listCountryInterests(
  viewer: Viewer,
  { countryId, meta }: { countryId?: string; meta?: RequestMeta } = {},
) {
  if (!canViewInterestList(viewer)) return [];
  const rows = await db.projectInterest.findMany({
    where: listWhere(viewer, countryId),
    orderBy: [
      { status: "asc" },
      { project: { country: { name: "asc" } } },
      { project: { title: "asc" } },
      { createdAt: "asc" },
    ],
    select: LIST_SELECT,
  });
  await writeAudit({
    actorId: viewer.id,
    action: INTEREST_AUDIT.LIST,
    entityType: "ProjectInterest",
    meta,
    metadata: { count: rows.length, ...(countryId ? { countryId } : {}) },
  });
  return rows;
}

export const INTEREST_EXPORT_HEADER = [
  "Country",
  "Project",
  "Virtual only",
  "Status",
  "Organisation",
  "Contact",
  "Contact email",
  "Role",
  "Account email",
  "Note",
  "Registered",
  "Last changed",
] as const;

/** CSV of the expressions of interest the viewer may list, for relaying to the countries. */
export async function exportInterestsCsv(
  viewer: Viewer,
  { countryId, meta }: { countryId?: string; meta?: RequestMeta } = {},
): Promise<{ csv: string; count: number }> {
  if (!canViewInterestList(viewer)) throw new InterestError("forbidden");
  const rows = await db.projectInterest.findMany({
    where: listWhere(viewer, countryId),
    orderBy: [
      { project: { country: { name: "asc" } } },
      { project: { title: "asc" } },
      { createdAt: "asc" },
    ],
    select: LIST_SELECT,
  });
  await writeAudit({
    actorId: viewer.id,
    action: INTEREST_AUDIT.EXPORT,
    entityType: "ProjectInterest",
    meta,
    metadata: { count: rows.length, ...(countryId ? { countryId } : {}) },
  });
  const csv = toCsv(
    INTEREST_EXPORT_HEADER,
    rows.map((r) => [
      r.project.country.name,
      r.project.title,
      r.project.virtualOnly ? "Yes" : "No",
      r.status === ProjectInterestStatus.ACTIVE ? "Interested" : "Withdrawn",
      r.organisation,
      r.contactName,
      r.contactEmail,
      r.role,
      r.requester.email,
      r.note,
      r.createdAt,
      r.updatedAt,
    ]),
  );
  return { csv, count: rows.length };
}

/**
 * Admins mark a project virtual-only (no meeting times at the Summit; investors can only register interest) or
 * switch it back. Audited.
 */
export async function setProjectVirtualOnly(
  viewer: Viewer,
  projectId: string,
  virtualOnly: boolean,
  { meta }: { meta?: RequestMeta } = {},
): Promise<void> {
  if (!canSetVirtualOnly(viewer)) throw new InterestError("forbidden");
  await db.$transaction(async (tx) => {
    const project = await tx.project.findUnique({
      where: { id: projectId },
      select: { id: true, virtualOnly: true, countryId: true },
    });
    if (!project) throw new InterestError("not_found");
    if (project.virtualOnly === virtualOnly) return;
    await tx.project.update({
      where: { id: projectId },
      data: { virtualOnly },
    });
    await writeAudit(
      {
        actorId: viewer.id,
        action: INTEREST_AUDIT.VIRTUAL_ONLY,
        entityType: "Project",
        entityId: projectId,
        meta,
        metadata: { countryId: project.countryId, virtualOnly },
      },
      tx,
    );
  });
}
