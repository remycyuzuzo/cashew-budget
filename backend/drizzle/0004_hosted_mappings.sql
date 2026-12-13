CREATE TABLE "account_settings" (
	"user_id" text NOT NULL,
	"key" varchar(64) NOT NULL,
	"value" jsonb NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_settings_user_id_key_pk" PRIMARY KEY("user_id","key"),
	CONSTRAINT "portable_setting_key" CHECK ("account_settings"."key" in
    ('theme','locale','first_day_of_week','date_format','number_format','show_cents','show_expense_total')),
	CONSTRAINT "portable_setting_value" CHECK (jsonb_typeof("account_settings"."value") in ('string','number','boolean','object'))
);
--> statement-breakpoint
CREATE TABLE "associated_titles" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	"title" varchar(250) NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"exact_match" boolean DEFAULT false NOT NULL,
	CONSTRAINT "associated_titles_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "associated_title_version" CHECK ("associated_titles"."version" > 0),
	CONSTRAINT "associated_title_nonempty" CHECK (length(trim("associated_titles"."title")) > 0)
);
--> statement-breakpoint
CREATE TABLE "budget_categories" (
	"user_id" text NOT NULL,
	"budget_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	"excluded" boolean DEFAULT false NOT NULL,
	CONSTRAINT "budget_categories_user_id_budget_id_category_id_pk" PRIMARY KEY("user_id","budget_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "budget_transaction_exclusions" (
	"user_id" text NOT NULL,
	"budget_id" varchar(128) NOT NULL,
	"transaction_id" varchar(128) NOT NULL,
	CONSTRAINT "budget_transaction_exclusions_user_id_budget_id_transaction_id_pk" PRIMARY KEY("user_id","budget_id","transaction_id")
);
--> statement-breakpoint
CREATE TABLE "budget_wallets" (
	"user_id" text NOT NULL,
	"budget_id" varchar(128) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"currency" varchar(3) NOT NULL,
	CONSTRAINT "budget_wallets_user_id_budget_id_wallet_id_pk" PRIMARY KEY("user_id","budget_id","wallet_id")
);
--> statement-breakpoint
CREATE TABLE "budgets" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" varchar(250) NOT NULL,
	"amount" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"income" boolean DEFAULT false NOT NULL,
	"start_at" timestamp with time zone NOT NULL,
	"end_at" timestamp with time zone NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"pinned" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"added_transactions_only" boolean DEFAULT false NOT NULL,
	"absolute_limit" boolean DEFAULT false NOT NULL,
	"period_unit" text,
	"period_length" integer,
	"filters" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"colour" varchar(32),
	CONSTRAINT "budgets_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_budget_currency_direction" UNIQUE("user_id","id","currency","income"),
	CONSTRAINT "owner_budget_currency" UNIQUE("user_id","id","currency"),
	CONSTRAINT "owner_budget_direction" UNIQUE("user_id","id","income"),
	CONSTRAINT "budget_version" CHECK ("budgets"."version" > 0),
	CONSTRAINT "budget_dates" CHECK ("budgets"."end_at" >= "budgets"."start_at"),
	CONSTRAINT "budget_amount" CHECK ("budgets"."amount" > 0 AND abs("budgets"."amount") < 1e18 AND
    scale("budgets"."amount") <= CASE WHEN "budgets"."currency" = 'RWF' THEN 0 ELSE 2 END),
	CONSTRAINT "budget_period" CHECK (("budgets"."period_unit" IS NULL AND "budgets"."period_length" IS NULL) OR
    ("budgets"."period_unit" in ('day','week','month','year') AND "budgets"."period_length" > 0)),
	CONSTRAINT "budget_filters_object" CHECK (jsonb_typeof("budgets"."filters") = 'object')
);
--> statement-breakpoint
CREATE TABLE "category_budget_limits" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"budget_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"amount" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"income" boolean NOT NULL,
	CONSTRAINT "category_budget_limits_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "category_limit_scope" UNIQUE("user_id","budget_id","category_id","wallet_id"),
	CONSTRAINT "category_limit_version" CHECK ("category_budget_limits"."version" > 0),
	CONSTRAINT "category_limit_amount" CHECK ("category_budget_limits"."amount" >= 0 AND abs("category_budget_limits"."amount") < 1e18 AND
    scale("category_budget_limits"."amount") <= CASE WHEN "category_budget_limits"."currency" = 'RWF' THEN 0 ELSE 2 END)
);
--> statement-breakpoint
CREATE TABLE "category_parents" (
	"user_id" text NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"parent_category_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	CONSTRAINT "category_parents_user_id_category_id_pk" PRIMARY KEY("user_id","category_id"),
	CONSTRAINT "different_parent_category" CHECK ("category_parents"."category_id" <> "category_parents"."parent_category_id")
);
--> statement-breakpoint
CREATE TABLE "deletion_history" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"entity" text NOT NULL,
	"record_id" varchar(128) NOT NULL,
	"record_version" bigint NOT NULL,
	"source" text DEFAULT 'user' NOT NULL,
	"deleted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "deletion_history_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "deletion_record_version" UNIQUE("user_id","entity","record_id","record_version"),
	CONSTRAINT "deletion_positive_version" CHECK ("deletion_history"."record_version" > 0),
	CONSTRAINT "deletion_entity" CHECK ("deletion_history"."entity" in
    ('wallet','category','transaction','objective','budget','category_limit',
     'associated_title','scanner_draft','attachment')),
	CONSTRAINT "deletion_source" CHECK ("deletion_history"."source" in ('user','migration','retention'))
);
--> statement-breakpoint
CREATE TABLE "import_batch_records" (
	"user_id" text NOT NULL,
	"batch_id" uuid NOT NULL,
	"entity" text NOT NULL,
	"source_id" varchar(128) NOT NULL,
	"target_id" varchar(128),
	"status" text NOT NULL,
	"error_code" varchar(80),
	CONSTRAINT "import_batch_records_user_id_batch_id_entity_source_id_pk" PRIMARY KEY("user_id","batch_id","entity","source_id"),
	CONSTRAINT "import_record_entity" CHECK ("import_batch_records"."entity" in
    ('wallets','categories','objectives','transactions','budgets','category_budget_limits',
     'associated_titles','app_settings','scanner_templates','delete_logs')),
	CONSTRAINT "import_record_status" CHECK ("import_batch_records"."status" in ('imported','skipped','error')),
	CONSTRAINT "import_record_result" CHECK (("import_batch_records"."status" = 'imported' AND "import_batch_records"."target_id" IS NOT NULL
    AND "import_batch_records"."error_code" IS NULL) OR ("import_batch_records"."status" = 'skipped' AND "import_batch_records"."target_id" IS NULL
    AND "import_batch_records"."error_code" IS NULL) OR ("import_batch_records"."status" = 'error' AND "import_batch_records"."target_id" IS NULL
    AND "import_batch_records"."error_code" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "import_batches" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"source_schema" integer NOT NULL,
	"source_fingerprint" text NOT NULL,
	"status" text DEFAULT 'staged' NOT NULL,
	"counts" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"sanitized_error" varchar(160),
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"committed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "import_batches_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "import_source_once" UNIQUE("user_id","source_fingerprint"),
	CONSTRAINT "import_source_schema" CHECK ("import_batches"."source_schema" > 0),
	CONSTRAINT "import_status" CHECK ("import_batches"."status" in ('staged','validated','committed','failed','rolled_back')),
	CONSTRAINT "import_counts_object" CHECK (jsonb_typeof("import_batches"."counts") = 'object'),
	CONSTRAINT "import_commit_state" CHECK (("import_batches"."status" = 'committed') = ("import_batches"."committed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "objectives" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"type" text NOT NULL,
	"name" varchar(250) NOT NULL,
	"target_amount" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"income" boolean DEFAULT false NOT NULL,
	"position" integer DEFAULT 0 NOT NULL,
	"colour" varchar(32),
	"icon_name" varchar(120),
	"emoji_icon_name" varchar(120),
	"pinned" boolean DEFAULT true NOT NULL,
	"archived" boolean DEFAULT false NOT NULL,
	"end_at" timestamp with time zone,
	CONSTRAINT "objectives_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_objective_direction" UNIQUE("user_id","id","income"),
	CONSTRAINT "objective_version" CHECK ("objectives"."version" > 0),
	CONSTRAINT "objective_type" CHECK ("objectives"."type" in ('goal','loan','savings')),
	CONSTRAINT "objective_amount" CHECK ("objectives"."target_amount" > 0 AND abs("objectives"."target_amount") < 1e18 AND
    scale("objectives"."target_amount") <= CASE WHEN "objectives"."currency" = 'RWF' THEN 0 ELSE 2 END)
);
--> statement-breakpoint
CREATE TABLE "recurrence_schedules" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"title" varchar(250) NOT NULL,
	"note" varchar(500) DEFAULT '' NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"amount" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"income" boolean NOT NULL,
	"period_unit" text NOT NULL,
	"period_length" integer NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"next_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone,
	"active" boolean DEFAULT true NOT NULL,
	CONSTRAINT "recurrence_schedules_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_recurrence_direction_currency" UNIQUE("user_id","id","currency","income"),
	CONSTRAINT "recurrence_version" CHECK ("recurrence_schedules"."version" > 0),
	CONSTRAINT "recurrence_period" CHECK ("recurrence_schedules"."period_unit" in ('day','week','month','year') AND "recurrence_schedules"."period_length" > 0),
	CONSTRAINT "recurrence_dates" CHECK ("recurrence_schedules"."ends_at" IS NULL OR "recurrence_schedules"."ends_at" >= "recurrence_schedules"."starts_at"),
	CONSTRAINT "recurrence_direction_sign" CHECK ("recurrence_schedules"."amount" <> 0 AND ("recurrence_schedules"."amount" > 0) = "recurrence_schedules"."income"),
	CONSTRAINT "recurrence_amount_precision" CHECK (abs("recurrence_schedules"."amount") < 1e18 AND
    scale("recurrence_schedules"."amount") <= CASE WHEN "recurrence_schedules"."currency" = 'RWF' THEN 0 ELSE 2 END)
);
--> statement-breakpoint
CREATE TABLE "scanner_drafts" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" varchar(250) NOT NULL,
	"source" text DEFAULT 'legacy_email' NOT NULL,
	"definition" jsonb NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"income" boolean DEFAULT false NOT NULL,
	"enabled" boolean DEFAULT false NOT NULL,
	CONSTRAINT "scanner_drafts_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "scanner_draft_version" CHECK ("scanner_drafts"."version" > 0),
	CONSTRAINT "scanner_draft_source" CHECK ("scanner_drafts"."source" = 'legacy_email'),
	CONSTRAINT "scanner_draft_disabled" CHECK ("scanner_drafts"."enabled" = false),
	CONSTRAINT "scanner_draft_definition" CHECK (jsonb_typeof("scanner_drafts"."definition") = 'object')
);
--> statement-breakpoint
CREATE TABLE "transaction_attachments" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"transaction_id" varchar(128) NOT NULL,
	"file_name" varchar(250) NOT NULL,
	"media_type" varchar(120) NOT NULL,
	"byte_length" bigint NOT NULL,
	"sha256" varchar(64) NOT NULL,
	"storage_key" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transaction_attachments_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "transaction_attachment_digest" UNIQUE("user_id","transaction_id","sha256"),
	CONSTRAINT "attachment_size" CHECK ("transaction_attachments"."byte_length" >= 0 AND "transaction_attachments"."byte_length" <= 26214400),
	CONSTRAINT "attachment_sha256" CHECK ("transaction_attachments"."sha256" ~ '^[0-9a-f]{64}$')
);
--> statement-breakpoint
CREATE TABLE "transfer_pairs" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"currency" varchar(3) NOT NULL,
	"from_wallet_id" varchar(128) NOT NULL,
	"to_wallet_id" varchar(128) NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "transfer_pairs_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_transfer_currency" UNIQUE("user_id","id","currency"),
	CONSTRAINT "transfer_different_wallets" CHECK ("transfer_pairs"."from_wallet_id" <> "transfer_pairs"."to_wallet_id")
);
--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "colour" varchar(32);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "icon_name" varchar(120);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "emoji_icon_name" varchar(120);--> statement-breakpoint
ALTER TABLE "categories" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "subcategory_id" varchar(128);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "objective_id" varchar(128);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "objective_loan_id" varchar(128);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "transfer_id" uuid;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "transfer_side" text;--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "recurrence_id" varchar(128);--> statement-breakpoint
ALTER TABLE "transactions" ADD COLUMN "original_due_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "colour" varchar(32);--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "icon_name" varchar(120);--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "position" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "currency_format" varchar(32);--> statement-breakpoint
ALTER TABLE "wallets" ADD COLUMN "decimals" integer DEFAULT 2 NOT NULL;--> statement-breakpoint
ALTER TABLE "account_settings" ADD CONSTRAINT "account_settings_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "associated_titles" ADD CONSTRAINT "associated_titles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "associated_titles" ADD CONSTRAINT "associated_title_category" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_category_parent" FOREIGN KEY ("user_id","budget_id","income") REFERENCES "public"."budgets"("user_id","id","income") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_categories" ADD CONSTRAINT "budget_category_owned" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_transaction_exclusions" ADD CONSTRAINT "budget_transaction_exclusions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_transaction_exclusions" ADD CONSTRAINT "budget_exclusion_budget" FOREIGN KEY ("user_id","budget_id") REFERENCES "public"."budgets"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_transaction_exclusions" ADD CONSTRAINT "budget_exclusion_transaction" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_wallets" ADD CONSTRAINT "budget_wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_wallets" ADD CONSTRAINT "budget_wallet_parent" FOREIGN KEY ("user_id","budget_id","currency") REFERENCES "public"."budgets"("user_id","id","currency") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budget_wallets" ADD CONSTRAINT "budget_wallet_owned" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budgets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "budgets" ADD CONSTRAINT "budget_own_wallet" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budget_limits" ADD CONSTRAINT "category_budget_limits_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budget_limits" ADD CONSTRAINT "category_limit_budget" FOREIGN KEY ("user_id","budget_id","currency","income") REFERENCES "public"."budgets"("user_id","id","currency","income") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budget_limits" ADD CONSTRAINT "category_limit_category" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_budget_limits" ADD CONSTRAINT "category_limit_wallet" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_parents" ADD CONSTRAINT "category_parents_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_parents" ADD CONSTRAINT "category_child_direction" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "category_parents" ADD CONSTRAINT "category_parent_direction" FOREIGN KEY ("user_id","parent_category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "deletion_history" ADD CONSTRAINT "deletion_history_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_batch_records_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batch_records" ADD CONSTRAINT "import_record_batch" FOREIGN KEY ("user_id","batch_id") REFERENCES "public"."import_batches"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "import_batches" ADD CONSTRAINT "import_batches_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objectives_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "objectives" ADD CONSTRAINT "objective_own_wallet" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_schedules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_own_wallet" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recurrence_schedules" ADD CONSTRAINT "recurrence_own_category" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scanner_drafts" ADD CONSTRAINT "scanner_drafts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scanner_drafts" ADD CONSTRAINT "scanner_draft_wallet" FOREIGN KEY ("user_id","wallet_id") REFERENCES "public"."wallets"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "scanner_drafts" ADD CONSTRAINT "scanner_draft_category" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_attachments" ADD CONSTRAINT "transaction_attachments_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transaction_attachments" ADD CONSTRAINT "attachment_transaction" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_pairs" ADD CONSTRAINT "transfer_pairs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_pairs" ADD CONSTRAINT "transfer_from_own_wallet" FOREIGN KEY ("user_id","from_wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transfer_pairs" ADD CONSTRAINT "transfer_to_own_wallet" FOREIGN KEY ("user_id","to_wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "associated_title_match" ON "associated_titles" USING btree ("user_id","category_id",lower("title"),"exact_match") WHERE "associated_titles"."deleted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "deletion_history_order" ON "deletion_history" USING btree ("user_id","deleted_at");--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_subcategory_direction" FOREIGN KEY ("user_id","subcategory_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_objective" FOREIGN KEY ("user_id","objective_id") REFERENCES "public"."objectives"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_loan_objective" FOREIGN KEY ("user_id","objective_loan_id") REFERENCES "public"."objectives"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_transfer_pair" FOREIGN KEY ("user_id","transfer_id","currency") REFERENCES "public"."transfer_pairs"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_recurrence_schedule" FOREIGN KEY ("user_id","recurrence_id","currency","income") REFERENCES "public"."recurrence_schedules"("user_id","id","currency","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transfer_fields" CHECK (("transactions"."transfer_id" IS NULL AND "transactions"."transfer_side" IS NULL)
    OR ("transactions"."transfer_id" IS NOT NULL AND "transactions"."transfer_side" in ('debit','credit')));--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallet_decimals" CHECK ("wallets"."decimals" between 0 and 2);