"use server";

import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { requestMetaFrom } from "@/lib/audit";
import { takeToken } from "@/lib/auth/rate-limit";
import { acceptMeetingByToken } from "@/lib/meetings/bilateral";

// 5 Dec: the company accepts one bilateral meeting. No account: the token (bound by the page) is the only
// authorisation and is resolved through the policy module (src/lib/authz/meeting-accept). Opening the link never
// accepts; only this button does, so mail scanners that follow links cannot accept for the company.

export async function acceptMeetingAction(token: string): Promise<void> {
  const meta = requestMetaFrom(await headers());
  if (!takeToken("meetingAccept", meta.ip)) {
    redirect(`/meetings/accept/${encodeURIComponent(token)}?busy=1`);
  }
  await acceptMeetingByToken(token, { meta });
  redirect(`/meetings/accept/${encodeURIComponent(token)}`);
}
