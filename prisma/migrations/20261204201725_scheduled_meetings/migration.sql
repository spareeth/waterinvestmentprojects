-- CreateEnum
CREATE TYPE "ScheduledMeetingStatus" AS ENUM ('PROPOSED', 'ACCEPTED', 'CANCELLED');

-- CreateTable
CREATE TABLE "ScheduledMeeting" (
    "id" TEXT NOT NULL,
    "countryId" TEXT NOT NULL,
    "signupId" TEXT,
    "organisation" TEXT NOT NULL,
    "contactName" TEXT NOT NULL,
    "contactEmail" TEXT NOT NULL,
    "contactRole" TEXT NOT NULL DEFAULT '',
    "venue" TEXT NOT NULL,
    "startsAt" TIMESTAMP(3) NOT NULL,
    "endsAt" TIMESTAMP(3) NOT NULL,
    "counterproposed" BOOLEAN NOT NULL DEFAULT false,
    "projectTitles" TEXT[],
    "requestedStarts" TIMESTAMP(3)[],
    "status" "ScheduledMeetingStatus" NOT NULL DEFAULT 'PROPOSED',
    "acceptTokenHash" TEXT,
    "calendarSequence" INTEGER NOT NULL DEFAULT 0,
    "proposalSentAt" TIMESTAMP(3),
    "acceptedAt" TIMESTAMP(3),
    "inviteSentAt" TIMESTAMP(3),
    "cancelledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ScheduledMeeting_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CountryDelegate" (
    "id" TEXT NOT NULL,
    "countryId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "email" TEXT,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CountryDelegate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ScheduledMeeting_acceptTokenHash_key" ON "ScheduledMeeting"("acceptTokenHash");

-- CreateIndex
CREATE INDEX "ScheduledMeeting_countryId_startsAt_idx" ON "ScheduledMeeting"("countryId", "startsAt");

-- CreateIndex
CREATE INDEX "ScheduledMeeting_contactEmail_idx" ON "ScheduledMeeting"("contactEmail");

-- CreateIndex
CREATE INDEX "ScheduledMeeting_signupId_idx" ON "ScheduledMeeting"("signupId");

-- CreateIndex
CREATE INDEX "CountryDelegate_countryId_sortOrder_idx" ON "CountryDelegate"("countryId", "sortOrder");

-- AddForeignKey
ALTER TABLE "ScheduledMeeting" ADD CONSTRAINT "ScheduledMeeting_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "Country"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ScheduledMeeting" ADD CONSTRAINT "ScheduledMeeting_signupId_fkey" FOREIGN KEY ("signupId") REFERENCES "MeetingSignup"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CountryDelegate" ADD CONSTRAINT "CountryDelegate_countryId_fkey" FOREIGN KEY ("countryId") REFERENCES "Country"("id") ON DELETE CASCADE ON UPDATE CASCADE;
