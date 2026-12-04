import "server-only";
import { db } from "@/lib/db";
import type { DataOptions } from "./data";
import {
  generateUploadToken,
  hashUploadToken,
  isWellFormedUploadToken,
} from "./upload-token";

// 5 Dec (WBG, Jacob Kim): the only way from a /meetings/accept/<token> URL to a scheduled bilateral meeting. No
// account: the token in the company's matching email is the authorisation, and it opens exactly one meeting, so a
// company never sees another company's meetings. Same token format as upload links: 32 random bytes, only the
// SHA-256 is stored, malformed tokens never reach the database.

export const generateMeetingAcceptToken = generateUploadToken;
export const hashMeetingAcceptToken = hashUploadToken;

/** The id of the one meeting this token opens, or null. */
export async function resolveMeetingAcceptToken(
  token: string,
  { client = db }: DataOptions = {},
): Promise<string | null> {
  if (!isWellFormedUploadToken(token)) return null;
  const meeting = await client.scheduledMeeting.findUnique({
    where: { acceptTokenHash: hashUploadToken(token) },
    select: { id: true },
  });
  return meeting?.id ?? null;
}
