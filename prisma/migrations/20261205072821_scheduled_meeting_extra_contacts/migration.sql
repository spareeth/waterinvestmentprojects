-- AlterTable
ALTER TABLE "ScheduledMeeting" ADD COLUMN     "extraContacts" JSONB NOT NULL DEFAULT '[]';
