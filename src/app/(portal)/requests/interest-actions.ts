"use server";

import { refresh } from "next/cache";
import { headers } from "next/headers";
import { requestMetaFrom } from "@/lib/audit";
import { requireViewer } from "@/lib/authz";
import {
  INTEREST_MESSAGES,
  InterestError,
  saveInterest,
  setProjectVirtualOnly,
  withdrawInterest,
} from "@/lib/meetings/interests";

// Expression-of-interest server actions (2 Dec). Each one gets the Viewer itself and leaves every permission
// decision to the interests service (src/lib/authz/interests.ts). The project id is bound.

export interface InterestFormState {
  error?: string;
  fieldErrors?: Record<string, string>;
  success?: string;
}

async function meta() {
  return requestMetaFrom(await headers());
}

function text(formData: FormData, name: string): string {
  const v = formData.get(name);
  return typeof v === "string" ? v : "";
}

function refused(error: unknown): InterestFormState {
  if (!(error instanceof InterestError)) throw error;
  return {
    error:
      error.code === "invalid"
        ? (Object.values(error.fieldErrors)[0] ?? INTEREST_MESSAGES.invalid)
        : INTEREST_MESSAGES[error.code],
    fieldErrors: error.fieldErrors,
  };
}

export async function saveInterestAction(
  projectId: string,
  formData: FormData,
): Promise<InterestFormState> {
  const viewer = await requireViewer();
  try {
    const { created } = await saveInterest(
      viewer,
      projectId,
      {
        contactName: text(formData, "contactName"),
        contactEmail: text(formData, "contactEmail"),
        organisation: text(formData, "organisation"),
        role: text(formData, "role"),
        note: text(formData, "note"),
      },
      { meta: await meta() },
    );
    refresh();
    return {
      success: created
        ? "Thank you, your interest is registered. The Summit team will be in touch."
        : "Your details are updated.",
    };
  } catch (error) {
    return refused(error);
  }
}

export async function withdrawInterestAction(
  interestId: string,
): Promise<InterestFormState> {
  const viewer = await requireViewer();
  try {
    await withdrawInterest(viewer, interestId, { meta: await meta() });
  } catch (error) {
    return refused(error);
  }
  refresh();
  return { success: "Your interest is withdrawn." };
}

/** Admins: switch a project to virtual meetings only, or back. */
export async function setVirtualOnlyAction(
  projectId: string,
  virtualOnly: boolean,
): Promise<InterestFormState> {
  const viewer = await requireViewer();
  try {
    await setProjectVirtualOnly(viewer, projectId, virtualOnly, {
      meta: await meta(),
    });
  } catch (error) {
    return refused(error);
  }
  refresh();
  return {
    success: virtualOnly
      ? "Saved: virtual meetings only. Investors can register interest; no meeting times are shown."
      : "Saved: investors can sign up for meeting times again.",
  };
}
