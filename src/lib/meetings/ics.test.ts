// 5 Dec: the calendar file for bilateral meeting invitations follows RFC 5545 closely enough for Outlook and Gmail.

import { describe, expect, it } from "vitest";
import { buildIcs, escapeIcsText, foldIcsLine, icsUtc } from "./ics";

const event = {
  method: "REQUEST" as const,
  uid: "scheduled-meeting-abc@example.org",
  sequence: 0,
  stamp: new Date("2026-12-05T08:00:00Z"),
  start: new Date("2026-12-08T06:00:00Z"),
  end: new Date("2026-12-08T06:20:00Z"),
  summary: "Bilateral meeting: Example Fund and Fictional Country",
  description: "Line one\nVenue: Room 1, ADNEC; Abu Dhabi",
  location: "ADNEC Centre, Al Jimi room",
  organizer: { name: "Summit Team", email: "summit@example.org" },
  attendees: [
    { name: "Ivy Investor", email: "ivy@example.org" },
    { name: "team@example.org", email: "team@example.org", optional: true },
  ],
};

describe("buildIcs", () => {
  it("writes one event in UTC with CRLF line endings", () => {
    const ics = buildIcs(event);
    expect(ics.endsWith("\r\n")).toBe(true);
    expect(ics.split("\r\n").every((l) => !l.includes("\n"))).toBe(true);
    const lines = ics.replace(/\r\n /g, "").split("\r\n");
    expect(lines).toContain("METHOD:REQUEST");
    expect(lines).toContain("UID:scheduled-meeting-abc@example.org");
    expect(lines).toContain("SEQUENCE:0");
    expect(lines).toContain("DTSTART:20261208T060000Z");
    expect(lines).toContain("DTEND:20261208T062000Z");
    expect(lines).toContain("LOCATION:ADNEC Centre\\, Al Jimi room");
    expect(lines).toContain("STATUS:CONFIRMED");
    expect(lines).toContain(
      'ORGANIZER;CN="Summit Team":mailto:summit@example.org',
    );
    expect(
      lines.some(
        (l) =>
          l.startsWith('ATTENDEE;CN="Ivy Investor"') &&
          l.includes("ROLE=REQ-PARTICIPANT") &&
          l.includes("RSVP=TRUE") &&
          l.endsWith(":mailto:ivy@example.org"),
      ),
    ).toBe(true);
    expect(lines.some((l) => l.includes("ROLE=OPT-PARTICIPANT"))).toBe(true);
  });

  it("cancels under the same UID with a higher sequence", () => {
    const lines = buildIcs({ ...event, method: "CANCEL", sequence: 2 })
      .replace(/\r\n /g, "")
      .split("\r\n");
    expect(lines).toContain("METHOD:CANCEL");
    expect(lines).toContain("SEQUENCE:2");
    expect(lines).toContain("STATUS:CANCELLED");
    expect(lines.every((l) => !l.includes("RSVP=TRUE"))).toBe(true);
  });

  it("folds long lines at 75 octets, also inside multi-byte characters", () => {
    const folded = foldIcsLine(`DESCRIPTION:${"é".repeat(80)}`);
    for (const line of folded.split("\r\n")) {
      expect(new TextEncoder().encode(line).length).toBeLessThanOrEqual(75);
    }
    expect(folded.replace(/\r\n /g, "")).toBe(`DESCRIPTION:${"é".repeat(80)}`);
  });

  it("escapes text values", () => {
    expect(escapeIcsText("a,b;c\\d\ne")).toBe("a\\,b\\;c\\\\d\\ne");
    expect(icsUtc(new Date("2026-12-09T13:30:00Z"))).toBe("20261209T133000Z");
  });
});
