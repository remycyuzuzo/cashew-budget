ALTER TABLE "import_batch_records" DROP CONSTRAINT "import_record_status";--> statement-breakpoint
ALTER TABLE "import_batch_records" DROP CONSTRAINT "import_record_result";--> statement-breakpoint
ALTER TABLE "account_settings" ADD COLUMN "version" bigint DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "import_batch_records" ADD COLUMN "payload" jsonb;--> statement-breakpoint
ALTER TABLE "operations" ADD COLUMN "first_cursor" bigint;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD COLUMN "kind" text DEFAULT 'repetitive' NOT NULL;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD COLUMN "subcategory_id" varchar(128);--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD COLUMN "objective_id" varchar(128);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "kind" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "skipped" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "budget_id" varchar(128);--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_own_subcategory" FOREIGN KEY ("user_id","subcategory_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_own_objective" FOREIGN KEY ("user_id","objective_id") REFERENCES "public"."objectives"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_budget" FOREIGN KEY ("user_id","budget_id") REFERENCES "public"."budgets"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recurrence_occurrence" ON "transactions" USING btree ("user_id","recurrence_id","original_due_at") WHERE "transactions"."recurrence_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "transfer_leg" ON "transactions" USING btree ("user_id","transfer_id","transfer_side") WHERE "transactions"."transfer_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "account_settings" ADD CONSTRAINT "portable_setting_version" CHECK ("account_settings"."version" > 0);--> statement-breakpoint
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_record_status" CHECK ("import_batch_records"."status" in ('staged','imported','skipped','error'));--> statement-breakpoint
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_record_result" CHECK (("import_batch_records"."status" = 'imported' AND "import_batch_records"."target_id" IS NOT NULL
    AND "import_batch_records"."error_code" IS NULL) OR ("import_batch_records"."status" = 'skipped' AND "import_batch_records"."target_id" IS NULL
    AND "import_batch_records"."error_code" IS NULL) OR ("import_batch_records"."status" = 'error' AND "import_batch_records"."target_id" IS NULL
    AND "import_batch_records"."error_code" IS NOT NULL) OR ("import_batch_records"."status" = 'staged' AND "import_batch_records"."target_id" IS NULL
    AND "import_batch_records"."error_code" IS NULL AND "import_batch_records"."payload" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_kind" CHECK ("recurrence_schedules"."kind" in ('repetitive','subscription'));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transaction_kind" CHECK ("transactions"."kind" in ('credit','debt'));--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "recurrence_due_date" CHECK ("transactions"."recurrence_id" IS NULL OR "transactions"."original_due_at" IS NOT NULL);