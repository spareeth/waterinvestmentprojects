import type { Viewer } from "@/lib/authz";
import { getInterestPanel } from "@/lib/meetings/interests";
import { formatUaeTime } from "@/lib/submission/format";
import { InterestForm } from "./interest-form";

/**
 * "Register your interest" on a project page (2 Dec, WBG). On a virtual-only project it is the only way to ask
 * for a meeting; on other projects it sits under the meeting times, for investors who cannot meet the delegation
 * at the Summit. Renders nothing for anyone who may not register interest (src/lib/authz/interests.ts).
 */
export async function InterestPanel({
  viewer,
  projectId,
}: {
  viewer: Viewer;
  projectId: string;
}) {
  const panel = await getInterestPanel(viewer, projectId);
  if (!panel) return null;
  const { virtualOnly, countryName } = panel;
  return (
    <section
      aria-labelledby="interest-heading"
      className="flex flex-col gap-4 rounded-xl border bg-card p-6"
    >
      <div>
        <h2 id="interest-heading" className="text-lg font-semibold">
          {virtualOnly
            ? "Register your interest in this project"
            : "Cannot meet in Abu Dhabi? Register your interest"}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">
          {virtualOnly
            ? `The ${countryName} delegation for this project will not be at the Summit in person, so there are no meeting times to choose. Register your interest and the Summit team will pass it on to ${countryName} and help arrange a virtual meeting, also after the Summit.`
            : `If you cannot attend, or none of the times suit you, register your interest in this project. The Summit team will pass it on to ${countryName} and help arrange a meeting, which may be virtual or after the Summit.`}
        </p>
      </div>
      {panel.interest ? (
        <p className="rounded-lg border border-success-foreground/30 bg-success px-3 py-2 text-sm text-success-foreground">
          You have registered interest in this project (last changed{" "}
          {formatUaeTime(panel.interest.updatedAt)}). You can update your
          details below.
        </p>
      ) : null}
      <InterestForm
        projectId={projectId}
        defaults={panel.defaults}
        interestId={panel.interest?.id ?? null}
      />
    </section>
  );
}
