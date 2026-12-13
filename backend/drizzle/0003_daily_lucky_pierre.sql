CREATE TABLE "classification_rules" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"name" varchar(120) NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"conditions" jsonb NOT NULL,
	"target_category_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "classification_rules_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "classification_rule_version" CHECK ("classification_rules"."version" > 0),
	CONSTRAINT "classification_rule_conditions" CHECK (jsonb_typeof("classification_rules"."conditions") = 'array')
);
--> statement-breakpoint
CREATE TABLE "contact_aliases" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"contact_id" varchar(128) NOT NULL,
	"provider" varchar(80) NOT NULL,
	"value" varchar(250) NOT NULL,
	"verified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "contact_aliases_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "contact_alias_per_provider" UNIQUE("user_id","provider","value")
);
--> statement-breakpoint
CREATE TABLE "contacts" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" varchar(250) NOT NULL,
	CONSTRAINT "contacts_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "contact_version" CHECK ("contacts"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "pending_jobs" (
	"user_id" text NOT NULL,
	"receipt_id" uuid NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"lease_id" uuid,
	"lease_expires_at" timestamp with time zone,
	"next_attempt_at" timestamp with time zone DEFAULT now() NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"last_error" varchar(160),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "pending_jobs_user_id_receipt_id_pk" PRIMARY KEY("user_id","receipt_id"),
	CONSTRAINT "pending_job_state" CHECK ("pending_jobs"."state" in ('pending','published','leased','completed','failed')),
	CONSTRAINT "pending_job_attempts" CHECK ("pending_jobs"."attempts" >= 0),
	CONSTRAINT "pending_job_lease" CHECK (("pending_jobs"."state" = 'leased' AND "pending_jobs"."lease_id" IS NOT NULL
    AND "pending_jobs"."lease_expires_at" IS NOT NULL) OR ("pending_jobs"."state" <> 'leased' AND "pending_jobs"."lease_id" IS NULL
    AND "pending_jobs"."lease_expires_at" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "sms_deduplication" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"provider" varchar(80) NOT NULL,
	"event_fingerprint" text NOT NULL,
	"provider_reference_hash" text,
	"reliable_provider_reference" boolean DEFAULT false NOT NULL,
	"disposition" text DEFAULT 'accepted' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_deduplication_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "sms_dedup_receipt" UNIQUE("user_id","receipt_id"),
	CONSTRAINT "sms_dedup_reference_reliability" CHECK (NOT "sms_deduplication"."reliable_provider_reference"
    OR "sms_deduplication"."provider_reference_hash" IS NOT NULL),
	CONSTRAINT "sms_dedup_disposition" CHECK ("sms_deduplication"."disposition" in
    ('accepted','posted','duplicate','rejected','deleted'))
);
--> statement-breakpoint
CREATE TABLE "sms_devices" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"token_hash" text NOT NULL,
	"scope" text DEFAULT 'sms:submit' NOT NULL,
	"allowed_source" varchar(80) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"revoked_at" timestamp with time zone,
	"last_used_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_devices_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "sms_device_token_hash" UNIQUE("token_hash"),
	CONSTRAINT "sms_device_scope" CHECK ("sms_devices"."scope" = 'sms:submit'),
	CONSTRAINT "sms_device_expiry" CHECK ("sms_devices"."expires_at" > "sms_devices"."created_at")
);
--> statement-breakpoint
CREATE TABLE "sms_import_links" (
	"user_id" text NOT NULL,
	"receipt_id" uuid NOT NULL,
	"transaction_id" varchar(128) NOT NULL,
	"template_id" uuid,
	"template_version" integer,
	"rule_id" uuid,
	"rule_version" bigint,
	"contact_id" varchar(128),
	"matched_reason" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"manual_override" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_import_links_user_id_receipt_id_pk" PRIMARY KEY("user_id","receipt_id"),
	CONSTRAINT "sms_import_transaction" UNIQUE("user_id","transaction_id"),
	CONSTRAINT "sms_import_template_pair" CHECK (("sms_import_links"."template_id" IS NULL) = ("sms_import_links"."template_version" IS NULL)),
	CONSTRAINT "sms_import_rule_pair" CHECK (("sms_import_links"."rule_id" IS NULL) = ("sms_import_links"."rule_version" IS NULL)),
	CONSTRAINT "sms_import_reason_object" CHECK (jsonb_typeof("sms_import_links"."matched_reason") = 'object')
);
--> statement-breakpoint
CREATE TABLE "sms_receipts" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"device_id" uuid NOT NULL,
	"delivery_id" uuid NOT NULL,
	"payload_fingerprint" text NOT NULL,
	"sender_fingerprint" text NOT NULL,
	"body_ciphertext" text,
	"body_iv" text,
	"body_auth_tag" text,
	"key_version" integer,
	"body_expires_at" timestamp with time zone,
	"body_purged_at" timestamp with time zone,
	"received_at" timestamp with time zone NOT NULL,
	"state" text DEFAULT 'accepted' NOT NULL,
	"error_code" varchar(80),
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_receipts_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "sms_delivery_per_device" UNIQUE("user_id","device_id","delivery_id"),
	CONSTRAINT "sms_receipt_state" CHECK ("sms_receipts"."state" in
    ('accepted','processing','posted','needs_review','duplicate','rejected','failed')),
	CONSTRAINT "sms_receipt_encrypted_body" CHECK ((
    "sms_receipts"."body_ciphertext" IS NOT NULL AND "sms_receipts"."body_iv" IS NOT NULL AND "sms_receipts"."body_auth_tag" IS NOT NULL
    AND "sms_receipts"."key_version" IS NOT NULL AND "sms_receipts"."key_version" > 0 AND "sms_receipts"."body_purged_at" IS NULL
  ) OR (
    "sms_receipts"."body_ciphertext" IS NULL AND "sms_receipts"."body_iv" IS NULL AND "sms_receipts"."body_auth_tag" IS NULL
    AND "sms_receipts"."key_version" IS NULL AND "sms_receipts"."body_purged_at" IS NOT NULL
  ))
);
--> statement-breakpoint
CREATE TABLE "sms_template_versions" (
	"user_id" text NOT NULL,
	"template_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"definition" jsonb NOT NULL,
	"examples" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"published_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_template_versions_user_id_template_id_version_pk" PRIMARY KEY("user_id","template_id","version"),
	CONSTRAINT "sms_template_version_positive" CHECK ("sms_template_versions"."version" > 0),
	CONSTRAINT "sms_template_definition_object" CHECK (jsonb_typeof("sms_template_versions"."definition") = 'object'),
	CONSTRAINT "sms_template_examples_array" CHECK (jsonb_typeof("sms_template_versions"."examples") = 'array')
);
--> statement-breakpoint
CREATE TABLE "sms_templates" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"name" varchar(120) NOT NULL,
	"provider" varchar(80) NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"fallback_category_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"priority" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sms_templates_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rules_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "classification_rules" ADD CONSTRAINT "classification_rule_own_category" FOREIGN KEY ("user_id","target_category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_aliases" ADD CONSTRAINT "contact_aliases_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_aliases" ADD CONSTRAINT "contact_alias_parent" FOREIGN KEY ("user_id","contact_id") REFERENCES "public"."contacts"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contacts" ADD CONSTRAINT "contacts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_jobs" ADD CONSTRAINT "pending_jobs_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "pending_jobs" ADD CONSTRAINT "pending_job_receipt" FOREIGN KEY ("user_id","receipt_id") REFERENCES "public"."sms_receipts"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_deduplication" ADD CONSTRAINT "sms_deduplication_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_deduplication" ADD CONSTRAINT "sms_dedup_receipt_parent" FOREIGN KEY ("user_id","receipt_id") REFERENCES "public"."sms_receipts"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_deduplication" ADD CONSTRAINT "sms_dedup_own_wallet" FOREIGN KEY ("user_id","wallet_id") REFERENCES "public"."wallets"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_devices" ADD CONSTRAINT "sms_devices_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_devices" ADD CONSTRAINT "sms_device_own_wallet" FOREIGN KEY ("user_id","wallet_id") REFERENCES "public"."wallets"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_links_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_receipt" FOREIGN KEY ("user_id","receipt_id") REFERENCES "public"."sms_receipts"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_transaction_parent" FOREIGN KEY ("user_id","transaction_id") REFERENCES "public"."transactions"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_template_version" FOREIGN KEY ("user_id","template_id","template_version") REFERENCES "public"."sms_template_versions"("user_id","template_id","version") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_rule" FOREIGN KEY ("user_id","rule_id") REFERENCES "public"."classification_rules"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_import_links" ADD CONSTRAINT "sms_import_contact" FOREIGN KEY ("user_id","contact_id") REFERENCES "public"."contacts"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_receipts" ADD CONSTRAINT "sms_receipts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_receipts" ADD CONSTRAINT "sms_receipt_own_device" FOREIGN KEY ("user_id","device_id") REFERENCES "public"."sms_devices"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_template_versions" ADD CONSTRAINT "sms_template_versions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_template_versions" ADD CONSTRAINT "sms_template_version_parent" FOREIGN KEY ("user_id","template_id") REFERENCES "public"."sms_templates"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_templates" ADD CONSTRAINT "sms_templates_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_templates" ADD CONSTRAINT "sms_template_own_wallet" FOREIGN KEY ("user_id","wallet_id") REFERENCES "public"."wallets"("user_id","id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sms_templates" ADD CONSTRAINT "sms_template_own_category" FOREIGN KEY ("user_id","fallback_category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "pending_jobs_due" ON "pending_jobs" USING btree ("state","next_attempt_at");--> statement-breakpoint
CREATE UNIQUE INDEX "sms_reliable_provider_reference" ON "sms_deduplication" USING btree ("user_id","provider","wallet_id","provider_reference_hash") WHERE "sms_deduplication"."reliable_provider_reference" AND "sms_deduplication"."provider_reference_hash" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "sms_receipts_by_state" ON "sms_receipts" USING btree ("user_id","state","created_at");--> statement-breakpoint
CREATE FUNCTION "enforce_sms_receipt_state_transition"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	IF NEW."state" = OLD."state" THEN
		RETURN NEW;
	END IF;

	IF (OLD."state" = 'accepted' AND NEW."state" IN ('processing', 'rejected'))
		OR (OLD."state" = 'processing' AND NEW."state" IN
			('accepted', 'posted', 'needs_review', 'duplicate', 'rejected', 'failed'))
		OR (OLD."state" = 'needs_review' AND NEW."state" IN
			('processing', 'posted', 'duplicate', 'rejected'))
		OR (OLD."state" = 'failed' AND NEW."state" = 'accepted') THEN
		RETURN NEW;
	END IF;

	RAISE EXCEPTION USING
		ERRCODE = '23514',
		CONSTRAINT = 'sms_receipt_state_transition',
		MESSAGE = format('invalid SMS receipt state transition: %s -> %s', OLD."state", NEW."state");
END;
$$;--> statement-breakpoint
CREATE TRIGGER "sms_receipt_state_transition"
BEFORE UPDATE OF "state" ON "sms_receipts"
FOR EACH ROW EXECUTE FUNCTION "enforce_sms_receipt_state_transition"();--> statement-breakpoint
CREATE FUNCTION "prevent_sms_template_version_update"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
	RAISE EXCEPTION USING
		ERRCODE = '23514',
		CONSTRAINT = 'sms_template_version_immutable',
		MESSAGE = 'published SMS template versions are immutable';
END;
$$;--> statement-breakpoint
CREATE TRIGGER "sms_template_version_immutable"
BEFORE UPDATE ON "sms_template_versions"
FOR EACH ROW EXECUTE FUNCTION "prevent_sms_template_version_update"();
