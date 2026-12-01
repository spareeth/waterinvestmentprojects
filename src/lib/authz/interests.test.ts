// @vitest-environment node
// 2 Dec: expression-of-interest permissions. The Postgres side (visible sets, cross-country and cross-investor
// isolation, audit, emails) is in tests/integration/project-interests.test.ts.

import { describe, expect, it } from "vitest";
import {
  CountryStatus,
  MembershipRole,
  ProjectStatus,
  UserRole,
} from "@/generated/prisma/enums";
import {
  canExpressInterest,
  canSetVirtualOnly,
  canViewInterestList,
  canWithdrawInterest,
  NO_INTEREST,
  projectInterestWhere,
} from "./interests";
import type { Viewer } from "./viewer";

function viewer(id: string, role: UserRole, countries: string[] = []): Viewer {
  return {
    id,
    role,
    memberships: countries.map((countryId) => ({
      countryId,
      role: MembershipRole.FOCAL_POINT,
    })),
  };
}

const admin = viewer("sa", UserRole.SUMMIT_ADMIN);
const focalA = viewer("fa", UserRole.COUNTRY, ["a"]);
const coordA = viewer("ca", UserRole.WBG_COORDINATOR, ["a"]);
const investor = viewer("i", UserRole.INVESTOR);
const investorStray = viewer("is", UserRole.INVESTOR, ["a"]);
const published = {
  countryId: "a",
  status: ProjectStatus.PUBLISHED,
  country: { status: CountryStatus.ACTIVE },
};

describe("expression of interest permissions", () => {
  it("shows each role only its own expressions of interest", () => {
    expect(projectInterestWhere(admin)).toEqual({});
    expect(projectInterestWhere(investor)).toEqual({ requesterId: "i" });
    // A stray membership never widens an investor's view.
    expect(projectInterestWhere(investorStray)).toEqual({
      requesterId: "is",
    });
    expect(projectInterestWhere(focalA)).toEqual({
      project: { countryId: { in: ["a"] } },
    });
    expect(projectInterestWhere(coordA)).toEqual({
      project: { countryId: { in: ["a"] } },
    });
    expect(projectInterestWhere(viewer("cn", UserRole.COUNTRY))).toEqual(
      NO_INTEREST,
    );
    expect(projectInterestWhere(null)).toEqual(NO_INTEREST);
  });

  it("lets only investors register interest, on projects in the pipeline, with no deadline", () => {
    expect(canExpressInterest(investor, published)).toBe(true);
    expect(
      canExpressInterest(investor, {
        ...published,
        status: ProjectStatus.DRAFT,
      }),
    ).toBe(false);
    expect(
      canExpressInterest(investor, {
        ...published,
        country: { status: CountryStatus.INACTIVE },
      }),
    ).toBe(false);
    for (const v of [admin, focalA, coordA, null]) {
      expect(canExpressInterest(v, published)).toBe(false);
    }
  });

  it("lets only the investor withdraw their own active interest", () => {
    const mine = { requesterId: "i", status: "ACTIVE" as const };
    expect(canWithdrawInterest(investor, mine)).toBe(true);
    expect(
      canWithdrawInterest(investor, { ...mine, status: "WITHDRAWN" }),
    ).toBe(false);
    for (const v of [admin, focalA, investorStray, null]) {
      expect(canWithdrawInterest(v, mine)).toBe(false);
    }
  });

  it("gives the list to admins, countries and coordinators, and the virtual-only switch to admins", () => {
    for (const v of [admin, focalA, coordA]) {
      expect(canViewInterestList(v)).toBe(true);
    }
    expect(canViewInterestList(investor)).toBe(false);
    expect(canViewInterestList(null)).toBe(false);
    expect(canSetVirtualOnly(admin)).toBe(true);
    for (const v of [focalA, coordA, investor, null]) {
      expect(canSetVirtualOnly(v)).toBe(false);
    }
  });
});
