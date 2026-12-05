// Bilateral meetings from Jacob Kim's final schedule (5 Dec, WBG). Runs on the server in the tools container; it
// uses the app's own services, so every change and email is audited exactly as in the portal.
//
//   npm run bilaterals -- import <file.json|-> [--apply]   check the schedule (review list); --apply saves it
//   npm run bilaterals -- list [--csv]                     every meeting and where it stands
//   npm run bilaterals -- proposals                        show the matching emails, send nothing
//   npm run bilaterals -- proposals --preview-to a@x,b@y   send each matching email to these addresses only
//   npm run bilaterals -- proposals --apply [--only c@x]   send the matching emails to the companies
//   npm run bilaterals -- accept <meetingId>               the team accepts for a company that replied by email
//   npm run bilaterals -- resend-invite <meetingId>        send the calendar invitation again
//   npm run bilaterals -- move <meetingId> --start 2026-12-08T10:00 [--venue "..."]
//   npm run bilaterals -- cancel <meetingId>
//
// On the server: docker compose -f compose.production.yml run --rm -T tools npm run bilaterals -- <command>
// The schedule file holds real contact details: keep it out of the repository.

import "dotenv/config";
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import {
  acceptMeeting,
  cancelMeeting,
  importSchedule,
  listScheduledMeetings,
  moveMeeting,
  sendMeetingInvite,
  sendProposals,
} from "@/lib/meetings/bilateral";
import { formatMeetingTime } from "@/lib/meetings/bilateral-emails";
import { db } from "@/lib/db";
import { toCsv } from "@/lib/requests/csv";

function list(value: string | undefined): string[] | undefined {
  const items = (value ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return items.length ? items : undefined;
}

function when(start: Date, end: Date): string {
  return formatMeetingTime(start, end);
}

async function main(): Promise<void> {
  const { positionals, values } = parseArgs({
    allowPositionals: true,
    options: {
      apply: { type: "boolean", default: false },
      csv: { type: "boolean", default: false },
      resend: { type: "boolean", default: false },
      "preview-to": { type: "string" },
      only: { type: "string" },
      start: { type: "string" },
      venue: { type: "string" },
    },
  });
  const [command, arg] = positionals;

  switch (command) {
    case "import": {
      if (!arg)
        throw new Error("Give the schedule file, or - for standard input.");
      const raw = JSON.parse(readFileSync(arg === "-" ? 0 : arg, "utf8"));
      const result = await importSchedule(raw, { apply: values.apply });
      for (const r of result.rows) {
        console.log(
          [
            r.organisation,
            r.country,
            when(r.startsAt, r.endsAt),
            r.venue,
            r.counterproposed ? "CHANGED TIME" : "requested time",
            `contact: ${r.contactName} <${r.contactEmail}>${r.contactRole ? `, ${r.contactRole}` : ""}`,
            ...(r.extraContacts.length
              ? [
                  `also: ${r.extraContacts.map((c) => `${c.name} <${c.email}>`).join("; ")}`,
                ]
              : []),
            `projects: ${r.projectTitles.join("; ") || "none"}`,
            `delegates: ${r.delegates} (${r.delegatesWithEmail} with email)`,
          ].join(" | "),
        );
      }
      const contacts = new Set(result.rows.map((r) => r.contactEmail));
      console.log(
        `\n${result.rows.length} meetings, ${contacts.size} matching emails.`,
      );
      if (result.warnings.length) {
        console.log(
          `\n${result.warnings.length} warning(s), these do not stop the import:`,
        );
        for (const w of result.warnings) console.log(`- ${w}`);
      }
      if (result.problems.length) {
        console.log(`\n${result.problems.length} problem(s), nothing saved:`);
        for (const p of result.problems) console.log(`- ${p}`);
        process.exitCode = 1;
      } else {
        console.log(
          result.applied
            ? "Saved."
            : "No problems. Run again with --apply to save.",
        );
      }
      break;
    }
    case "list": {
      const rows = await listScheduledMeetings();
      if (values.csv) {
        console.log(
          toCsv(
            [
              "id",
              "status",
              "organisation",
              "contact",
              "email",
              "also",
              "country",
              "time",
              "venue",
              "changed time",
              "projects",
              "delegates with email",
              "email sent",
              "accepted",
              "invitation sent",
            ],
            rows.map((r) => [
              r.id,
              r.status,
              r.organisation,
              r.contactName,
              r.contactEmail,
              r.extraContacts.map((c) => `${c.name} <${c.email}>`).join("; "),
              r.country,
              when(r.startsAt, r.endsAt),
              r.venue,
              r.counterproposed ? "yes" : "no",
              r.projectTitles.join("; "),
              `${r.delegatesWithEmail} of ${r.delegates}`,
              r.proposalSentAt?.toISOString() ?? "",
              r.acceptedAt?.toISOString() ?? "",
              r.inviteSentAt?.toISOString() ?? "",
            ]),
          ),
        );
      } else {
        for (const r of rows) {
          console.log(
            `${r.id} | ${r.status} | ${r.organisation} | ${r.country} | ${when(r.startsAt, r.endsAt)} | ${r.venue}`,
          );
        }
        console.log(`\n${rows.length} meetings.`);
      }
      break;
    }
    case "proposals": {
      const previewTo = list(values["preview-to"]);
      const outcomes = await sendProposals({
        apply: values.apply,
        previewTo,
        only: list(values.only),
        resend: values.resend,
      });
      for (const o of outcomes) {
        console.log(
          `\n=== ${o.contactEmail} (${o.meetingIds.length} meeting(s))${o.sent ? " SENT" : ""}`,
        );
        if (!values.apply && !previewTo) {
          console.log(`Subject: ${o.subject}\n\n${o.text}`);
        }
      }
      const sent = outcomes.filter((o) => o.sent).length;
      console.log(
        `\n${outcomes.length} matching email(s)${values.apply || previewTo ? `, ${sent} sent` : " (nothing sent)"}.`,
      );
      if ((values.apply || previewTo) && sent < outcomes.length)
        process.exitCode = 1;
      break;
    }
    case "accept": {
      if (!arg) throw new Error("Give the meeting id.");
      const view = await acceptMeeting(arg, { via: "team" });
      console.log(`${view.state}${view.invited ? ", invitation sent" : ""}`);
      break;
    }
    case "resend-invite": {
      if (!arg) throw new Error("Give the meeting id.");
      console.log(
        (await sendMeetingInvite(arg, "confirmed")) ? "Sent." : "Not sent.",
      );
      break;
    }
    case "move": {
      if (!arg) throw new Error("Give the meeting id.");
      await moveMeeting(arg, { start: values.start, venue: values.venue });
      console.log("Moved.");
      break;
    }
    case "cancel": {
      if (!arg) throw new Error("Give the meeting id.");
      await cancelMeeting(arg);
      console.log("Cancelled.");
      break;
    }
    default:
      throw new Error(
        "Commands: import, list, proposals, accept, resend-invite, move, cancel (see the top of scripts/bilaterals.ts).",
      );
  }
}

main()
  .catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
