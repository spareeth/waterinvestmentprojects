// Expressions of interest (2 Dec, WBG: Jacob Kim). An investor registers interest in one project without a meeting
// time: on virtual-only projects (the delegation is not in Abu Dhabi) and on any other project, for investors who
// cannot meet at the Summit. Pure: no database access.
// Visibility mirrors meeting sign-ups: the investor who registered it, the users of the project's country, that
// country's WBG coordinators (read only) and admins. Countries never see other countries' interests; investors
// never see other investors'. Nobody but the investor changes or withdraws it. No deadline: interest is collected
// before and after the Summit.

import type { Prisma } from "@/generated/prisma/client";
import { ProjectInterestStatus, UserRole } from "@/generated/prisma/enums";
import { canViewSignupList } from "./signups";
import {
  coordinatedCountryIds,
  inPipeline,
  isAdminViewer,
  ownCountryIds,
  type ProjectRef,
  type Viewer,
} from "./viewer";

/** Matches no expression of interest. */
export const NO_INTEREST: Prisma.ProjectInterestWhereInput = {
  id: { in: [] },
};

/**
 * Expressions of interest the viewer may read. Admins: all. Investors: their own. Country users and WBG
 * coordinators: those on their countries' projects. Anyone else: none.
 */
export function projectInterestWhere(
  viewer: Viewer | null,
): Prisma.ProjectInterestWhereInput {
  if (!viewer) return NO_INTEREST;
  if (isAdminViewer(viewer)) return {};
  if (viewer.role === UserRole.INVESTOR) return { requesterId: viewer.id };
  const countries = [
    ...ownCountryIds(viewer),
    ...coordinatedCountryIds(viewer),
  ];
  return countries.length > 0
    ? { project: { countryId: { in: countries } } }
    : NO_INTEREST;
}

/** Registering interest in a project: investors only, on projects in the pipeline. */
export function canExpressInterest(
  viewer: Viewer | null,
  project: ProjectRef,
): boolean {
  return viewer?.role === UserRole.INVESTOR && inPipeline(viewer, project);
}

/** Withdrawing: only the investor who registered it, while it is active. */
export function canWithdrawInterest(
  viewer: Viewer | null,
  interest: { requesterId: string; status: ProjectInterestStatus },
): boolean {
  return (
    viewer !== null &&
    interest.requesterId === viewer.id &&
    interest.status === ProjectInterestStatus.ACTIVE
  );
}

/** The country-side list (and its CSV): the same people as the sign-up list. */
export function canViewInterestList(viewer: Viewer | null): boolean {
  return canViewSignupList(viewer);
}

/** Marking a project virtual-only (no meeting times at the Summit): admins only. */
export function canSetVirtualOnly(viewer: Viewer | null): boolean {
  return isAdminViewer(viewer);
}
