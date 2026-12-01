import { randomUUID } from "node:crypto";
import { MembershipRole, UserRole, UserStatus } from "@/generated/prisma/enums";
import type { Actor } from "@/lib/authz/account-policies";
import { accountStage, type GateConfig } from "@/lib/authz/account-gate";
import { type Viewer, viewerFrom } from "@/lib/authz/viewer";
import { createAuth } from "@/lib/auth/auth";
import { appConfig } from "@/lib/config";
import { db } from "@/lib/db";
import { type Env, parseEnv } from "@/lib/env";

// Shared fixtures for the integration tests. Every row they create uses the reserved "@it.example" domain or an
// "it-" id, and cleanUp() removes it again, so the tests leave the local demo database as they found it.

export const IT_DOMAIN = "it.example";
export const PASSWORD = "Integration-test-pass-1";
export const COUNTRY_ID = "it-country";

/** Environment for the tests, independent of whatever flags the local .env has switched on. */
export function testEnv(overrides: Record<string, string> = {}): Env {
  return parseEnv({
    ...process.env,
    APP_ENV: "development",
    SELF_REGISTRATION_ENABLED: "false",
    AUTH_SECOND_STEP: "none",
    SESSION_IDLE_MINUTES: "120",
    SESSION_MAX_HOURS: "12",
    ...overrides,
  });
}

export function testAuth(overrides: Record<string, string> = {}) {
  return createAuth({ env: testEnv(overrides) });
}

/**
 * Strict gate (authenticator app required, AUTH_SECOND_STEP=totp), as most tests were written for it: users
 * need mfaEnabled to reach the portal.
 */
export const gate: GateConfig = {
  idleMinutes: 120,
  maxHours: 12,
  secondStep: "totp",
  investorAckVersion: appConfig.investorAcknowledgement.version,
};

/** The default since PLAN 0a.3: email and password only. */
export const gatePasswordOnly: GateConfig = { ...gate, secondStep: "none" };

export function uniqueEmail(label: string): string {
  return `${label}-${randomUUID().slice(0, 8)}@${IT_DOMAIN}`;
}

/** Request headers as a browser would send them, optionally with cookies. */
export function requestHeaders(cookie?: string): Headers {
  const h = new Headers({
    "user-agent": "integration-test",
    "x-forwarded-for": "198.51.100.7",
  });
  if (cookie) h.set("cookie", cookie);
  return h;
}

/** A tiny cookie jar: keeps the latest value of every cookie from Set-Cookie responses. */
export class CookieJar {
  private cookies = new Map<string, string>();

  store(response: Headers): this {
    for (const line of response.getSetCookie()) {
      const [pair, ...attributes] = line.split(";");
      const index = pair.indexOf("=");
      const name = pair.slice(0, index).trim();
      const value = pair.slice(index + 1).trim();
      const expired = attributes.some((a) =>
        /^\s*max-age=0\s*$/i.test(a.trim()),
      );
      if (expired || value === "") this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return this;
  }

  headers(): Headers {
    return requestHeaders(
      [...this.cookies].map(([n, v]) => `${n}=${v}`).join("; "),
    );
  }
}

export async function ensureCountry(): Promise<void> {
  await db.country.upsert({
    where: { id: COUNTRY_ID },
    create: { id: COUNTRY_ID, name: "Integration Country", iso3: "XZI" },
    update: {},
  });
}

/** Creates a user with the test password (and optionally a country membership). */
export async function createUser(input: {
  email?: string;
  role?: UserRole;
  status?: UserStatus;
  mfaEnabled?: boolean;
  /** First-use steps done: terms accepted and, for investors, the current investor acknowledgement too. */
  termsAccepted?: boolean;
  /** M2: signed in with a temporary password from an admin. */
  mustChangePassword?: boolean;
  membershipRole?: MembershipRole;
  /** Country for membershipRole; defaults to COUNTRY_ID (which is created on demand). Must exist otherwise. */
  countryId?: string;
}): Promise<{ id: string; email: string }> {
  const auth = testAuth();
  const email = input.email ?? uniqueEmail("user");
  const hash = await (await auth.$context).password.hash(PASSWORD);
  const user = await db.user.create({
    data: {
      email,
      name: "Integration Tester",
      role: input.role ?? UserRole.INVESTOR,
      status: input.status ?? UserStatus.ACTIVE,
      mfaEnabled: input.mfaEnabled ?? false,
      termsAcceptedAt: input.termsAccepted ? new Date() : null,
      investorAckTextVersion: input.termsAccepted
        ? appConfig.investorAcknowledgement.version
        : null,
      investorAckAcceptedAt: input.termsAccepted ? new Date() : null,
      mustChangePassword: input.mustChangePassword ?? false,
      emailVerified: true,
    },
    select: { id: true, email: true },
  });
  // Better Auth finds the password through the credential account whose accountId is the user id.
  await db.account.create({
    data: {
      userId: user.id,
      accountId: user.id,
      providerId: "credential",
      password: hash,
    },
  });
  if (input.membershipRole) {
    if (!input.countryId) await ensureCountry();
    await db.countryMembership.create({
      data: {
        userId: user.id,
        countryId: input.countryId ?? COUNTRY_ID,
        role: input.membershipRole,
      },
    });
  }
  return user;
}

/**
 * The Viewer the policy module would build for this user's session (null unless the account is active).
 * Uses the strict gate unless told otherwise.
 */
export async function viewerFor(
  userId: string,
  config: GateConfig = gate,
): Promise<Viewer | null> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      status: true,
      mfaEnabled: true,
      mustChangePassword: true,
      termsAcceptedAt: true,
      investorAckTextVersion: true,
      memberships: { select: { countryId: true, role: true } },
    },
  });
  return viewerFrom({
    stage: accountStage(user, config),
    user: {
      id: user.id,
      role: user.role,
      memberships: user.memberships,
    },
  });
}

export async function actorFor(userId: string): Promise<Actor> {
  const user = await db.user.findUniqueOrThrow({
    where: { id: userId },
    select: {
      id: true,
      role: true,
      memberships: { select: { countryId: true, role: true } },
    },
  });
  return user;
}

/** Removes everything the integration tests created. */
export async function cleanUp(): Promise<void> {
  // Test addresses are "@it.example" or, for organisation domains (M13), "@<something>.it.example".
  const users = await db.user.findMany({
    where: {
      OR: [
        { email: { endsWith: `@${IT_DOMAIN}` } },
        { email: { endsWith: `.${IT_DOMAIN}` } },
      ],
    },
    select: { id: true },
  });
  const ids = users.map((u) => u.id);
  // Project data hanging off the "it-" countries and rooms, children first.
  const itProject = { countryId: { startsWith: "it-" } };
  await db.slot.deleteMany({ where: { roomId: { startsWith: "it-" } } });
  await db.room.deleteMany({ where: { id: { startsWith: "it-" } } });
  const itRequest = {
    OR: [{ project: itProject }, { requesterId: { in: ids } }],
  };
  // Meeting slots (F9) held by test requests are freed, not deleted: the rooms are the real schedule's.
  await db.slot.updateMany({
    where: { meetingRequest: itRequest },
    data: { status: "OPEN", meetingRequestId: null },
  });
  await db.meetingRequest.deleteMany({ where: itRequest });
  // 2 Dec: expressions of interest of test investors or on "it-" country projects.
  await db.projectInterest.deleteMany({
    where: {
      OR: [
        { requesterId: { in: ids } },
        { project: { countryId: { startsWith: "it-" } } },
      ],
    },
  });
  // 25 Nov: meeting sign-ups of test investors or "it-" countries (blocks go with the country).
  await db.meetingSignup.deleteMany({
    where: {
      OR: [{ requesterId: { in: ids } }, { countryId: { startsWith: "it-" } }],
    },
  });
  // Upload links (M0) and submissions: for "it-" countries, created by integration test users, or (portal
  // uploads, M1) sent by an integration test user.
  const itLink = {
    OR: [{ countryId: { startsWith: "it-" } }, { createdById: { in: ids } }],
  };
  const itSubmission = {
    OR: [
      { countryId: { startsWith: "it-" } },
      { uploadLink: itLink },
      { uploaderEmail: { endsWith: `@${IT_DOMAIN}` } },
    ],
  };
  await db.document.deleteMany({
    where: { OR: [{ project: itProject }, { submission: itSubmission }] },
  });
  await db.project.deleteMany({
    where: { OR: [itProject, { submission: itSubmission }] },
  });
  await db.submission.deleteMany({ where: itSubmission });
  await db.uploadLink.deleteMany({ where: itLink });
  // Contacts made from test uploaders (M1); contacts of "it-" countries go with the country.
  await db.countryContact.deleteMany({
    where: { email: { endsWith: `@${IT_DOMAIN}` } },
  });
  await db.auditEvent.deleteMany({
    where: {
      OR: [
        { actorId: { in: ids } },
        { entityId: { in: ids } },
        { entityId: { startsWith: "it-" } },
        { metadata: { path: ["email"], string_ends_with: `@${IT_DOMAIN}` } },
        { userAgent: "integration-test" },
      ],
    },
  });
  await db.invitation.deleteMany({
    where: {
      OR: [
        { email: { endsWith: `@${IT_DOMAIN}` } },
        { invitedById: { in: ids } },
      ],
    },
  });
  await db.user.deleteMany({ where: { id: { in: ids } } });
  await db.country.deleteMany({ where: { id: { startsWith: "it-" } } });
  // M13: pre-approved test entries.
  await db.approvedContact.deleteMany({
    where: {
      OR: [
        { email: { endsWith: `@${IT_DOMAIN}` } },
        { email: { endsWith: `.${IT_DOMAIN}` } },
      ],
    },
  });
  await db.approvedOrganisation.deleteMany({
    where: { name: { startsWith: "IT " } },
  });
}
