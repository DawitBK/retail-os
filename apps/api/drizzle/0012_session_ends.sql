ALTER TABLE "refresh_tokens" ADD COLUMN "ends_at" timestamp with time zone;--> statement-breakpoint
-- Sessions that are open now had no end. They get the shortest one: half a day from here.
UPDATE "refresh_tokens" SET "ends_at" = least("expires_at", now() + interval '12 hours');--> statement-breakpoint
ALTER TABLE "refresh_tokens" ALTER COLUMN "ends_at" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "refresh_tokens" ADD COLUMN "till" boolean DEFAULT false NOT NULL;
