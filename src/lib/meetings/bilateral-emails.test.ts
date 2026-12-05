// 5 Dec (WBG, Jacob Kim): the matching email lists every meeting with its own accept link; the confirmation names
// both sides. British spelling, no em dashes, the HTML escapes what people typed.

import { describe, expect, it } from "vitest";
import {
  acceptedNotice,
  type BilateralMeetingFacts,
  greetingName,
  inviteDescription,
  inviteEmail,
  proposalEmail,
} from "./bilateral-emails";
import { uaeTime } from "./schedule";

const meeting: BilateralMeetingFacts = {
  countryName: "Fictional Country",
  organisation: "Example <Fund>",
  contactName: "Ivy Investor",
  contactRole: "Partner",
  venue: "ADNEC Centre, Al Jimi room",
  startsAt: uaeTime("2026-12-08", "10:00"),
  endsAt: uaeTime("2026-12-08", "10:20"),
  projectTitles: ["Desalination plant", "Wastewater reuse"],
  requestedStarts: [
    uaeTime("2026-12-09", "13:00"),
    uaeTime("2026-12-08", "16:00"),
  ],
  delegates: [
    { name: "Dana Delegate", title: "Secretary General" },
    { name: "Omar Officer", title: "" },
  ],
};

describe("proposalEmail", () => {
  const content = proposalEmail({
    contactName: "Ivy Investor",
    meetings: [
      { ...meeting, acceptUrl: "https://portal.example/meetings/accept/AAA" },
      {
        ...meeting,
        countryName: "Second Country",
        requestedStarts: [],
        delegates: [],
        acceptUrl: "https://portal.example/meetings/accept/BBB",
      },
    ],
  });

  it("lists each meeting with requested and matched times and its own link", () => {
    expect(content.subject).toContain("You are matched!");
    expect(content.subject).toContain("meetings");
    expect(content.text).toContain("Dear Ivy Investor,");
    expect(content.text).toContain("Meeting 1: Fictional Country");
    expect(content.text).toContain(
      "Government delegates: Dana Delegate, Secretary General; Omar Officer",
    );
    expect(content.text).toContain(
      "Requested meeting time(s): Tuesday 8 December, 16:00 to 16:20; Wednesday 9 December, 13:00 to 13:20",
    );
    expect(content.text).toContain(
      "Matched meeting time: Tuesday 8 December, 10:00 to 10:20 (UAE time)",
    );
    expect(content.text).toContain(
      "Accept this meeting: https://portal.example/meetings/accept/AAA",
    );
    expect(content.text).toContain("Meeting 2: Second Country");
    expect(content.text).toContain(
      "Government delegates: the Second Country delegation",
    );
    // No sign-up times: the line is left out rather than empty.
    expect(content.text.match(/Requested meeting time/g)).toHaveLength(1);
    expect(content.html).toContain(
      'href="https://portal.example/meetings/accept/BBB"',
    );
    expect(content.html.match(/Click to accept/g)).toHaveLength(2);
  });

  it("greets the company's team when several of its people share a meeting", () => {
    expect(greetingName(meeting)).toBe("Ivy Investor");
    expect(
      greetingName({
        ...meeting,
        otherContacts: [{ name: "Carl Colleague", role: "" }],
      }),
    ).toBe("Example <Fund> team");
  });

  it("uses no em dashes", () => {
    for (const part of [content.subject, content.text, content.html]) {
      expect(part).not.toContain("—");
    }
  });
});

describe("inviteEmail", () => {
  it("names both sides and escapes the HTML", () => {
    const content = inviteEmail(meeting);
    expect(content.subject).toBe(
      "Confirmed: Example <Fund> and Fictional Country, Tuesday 8 December, 10:00 to 10:20 (UAE time)",
    );
    expect(content.text).toContain("- Dana Delegate, Secretary General");
    expect(content.text).toContain("- Ivy Investor, Partner");
    expect(content.html).toContain("Example &lt;Fund&gt;");
    expect(content.html).not.toContain("Example <Fund>");
    expect(inviteEmail(meeting, "cancel").subject).toMatch(/^Cancelled:/);
    expect(inviteEmail(meeting, "update").subject).toMatch(/^Updated:/);
  });

  it("describes the meeting for the calendar entry", () => {
    const description = inviteDescription(meeting);
    expect(description).toContain("Venue: ADNEC Centre, Al Jimi room");
    expect(description).toContain("Fictional Country:");
  });

  it("tells the Summit mailbox who accepted", () => {
    const notice = acceptedNotice(
      meeting,
      "m1",
      uaeTime("2026-12-05", "09:15"),
    );
    expect(notice.subject).toContain("Meeting accepted: Example <Fund>");
    expect(notice.text).toContain("Reference: m1");
  });
});
