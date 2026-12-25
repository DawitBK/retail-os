CREATE SEQUENCE "public"."cash_count_number_seq" INCREMENT BY 1 MINVALUE 1 MAXVALUE 9223372036854775807 START WITH 1 CACHE 1;--> statement-breakpoint
CREATE TABLE "cash_counts" (
	"id" uuid PRIMARY KEY DEFAULT uuidv7() NOT NULL,
	"number" text NOT NULL,
	"counted_minor" bigint NOT NULL,
	"expected_minor" bigint NOT NULL,
	"status" text NOT NULL,
	"notes" text,
	"counted_by" uuid NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"journal_entry_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cash_counts_status_valid" CHECK ("cash_counts"."status" in ('BALANCED', 'PENDING', 'ACCEPTED', 'REJECTED', 'REPLACED')),
	CONSTRAINT "cash_counts_counted_non_negative" CHECK ("cash_counts"."counted_minor" >= 0),
	CONSTRAINT "cash_counts_balanced" CHECK (("cash_counts"."status" = 'BALANCED') = ("cash_counts"."counted_minor" = "cash_counts"."expected_minor")),
	CONSTRAINT "cash_counts_booked" CHECK (("cash_counts"."status" = 'ACCEPTED') = ("cash_counts"."journal_entry_id" is not null))
);
--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_counted_by_users_id_fk" FOREIGN KEY ("counted_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cash_counts" ADD CONSTRAINT "cash_counts_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "cash_counts_number_uq" ON "cash_counts" USING btree ("number");--> statement-breakpoint
CREATE UNIQUE INDEX "cash_counts_pending_uq" ON "cash_counts" USING btree ("status") WHERE "cash_counts"."status" = 'PENDING';--> statement-breakpoint
CREATE INDEX "cash_counts_created_idx" ON "cash_counts" USING btree ("created_at");--> statement-breakpoint
-- Where cash goes that is missing at a count, or comes from when there is too much.
INSERT INTO accounts (code, name, type, normal_balance, parent_code, is_system) VALUES
  ('6130', 'Cash Short and Over', 'EXPENSE', 'DEBIT', NULL, true);
