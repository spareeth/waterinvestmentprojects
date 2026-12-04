// @vitest-environment node
// 4 Dec: the sender name (MAIL_FROM_NAME) goes out with the Summit address; replies still reach the mailbox.

import { beforeEach, describe, expect, it, vi } from "vitest";

const sendMail = vi.fn(async () => ({}));
vi.mock("server-only", () => ({}));
vi.mock("@/lib/audit", () => ({ writeAudit: vi.fn() }));
vi.mock("nodemailer", () => ({
  default: { createTransport: vi.fn(() => ({ sendMail })) },
}));

const { mailerFrom } = await import("./index");
const { parseEnv } = await import("@/lib/env");

const base = {
  DATABASE_URL: "postgresql://user:pass@localhost:5432/db",
  BETTER_AUTH_SECRET: "x".repeat(32),
  MAIL_DRIVER: "smtp",
  SMTP_HOST: "smtp.example.org",
  SMTP_USER: "summit@example.org",
  SMTP_PASSWORD: "app-password",
  MAIL_FROM: "summit@example.org",
};
const message = { to: ["a@example.org"], subject: "Hello", text: "Body" };

describe("SMTP sender", () => {
  beforeEach(() => sendMail.mockClear());

  it("sends from the name and address when MAIL_FROM_NAME is set", async () => {
    const mailer = mailerFrom(
      parseEnv({ ...base, MAIL_FROM_NAME: "Water Investment Summit at UNWC" }),
    );
    await mailer.send(message);
    const from = {
      name: "Water Investment Summit at UNWC",
      address: "summit@example.org",
    };
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({ from, replyTo: from }),
    );
  });

  it("passes an HTML part and a calendar invitation to the transport", async () => {
    const mailer = mailerFrom(parseEnv(base));
    await mailer.send({
      ...message,
      html: "<p>Body</p>",
      calendar: { method: "REQUEST", content: "BEGIN:VCALENDAR" },
    });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        html: "<p>Body</p>",
        icalEvent: {
          method: "REQUEST",
          filename: "invite.ics",
          content: "BEGIN:VCALENDAR",
        },
      }),
    );
  });

  it("sends from the bare address without a name, and keeps a given reply-to", async () => {
    const mailer = mailerFrom(parseEnv(base));
    await mailer.send({ ...message, replyTo: "team@example.org" });
    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        from: "summit@example.org",
        replyTo: "team@example.org",
      }),
    );
  });
});
