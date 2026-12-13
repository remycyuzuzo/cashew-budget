CREATE TABLE "accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"provider_id" text NOT NULL,
	"account_id" text NOT NULL,
	"password" text,
	"access_token" text,
	"refresh_token" text,
	"id_token" text,
	"access_token_expires_at" timestamp with time zone,
	"refresh_token_expires_at" timestamp with time zone,
	"scope" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_account" UNIQUE("provider_id","account_id")
);
--> statement-breakpoint
CREATE TABLE "categories" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" varchar(250) NOT NULL,
	"income" boolean NOT NULL,
	CONSTRAINT "categories_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_category_direction" UNIQUE("user_id","id","income"),
	CONSTRAINT "category_version" CHECK ("categories"."version" > 0)
);
--> statement-breakpoint
CREATE TABLE "changes" (
	"user_id" text NOT NULL,
	"cursor" bigint NOT NULL,
	"entity" text NOT NULL,
	"record_id" varchar(128) NOT NULL,
	"version" bigint NOT NULL,
	"op" text NOT NULL,
	"record" jsonb,
	CONSTRAINT "changes_user_id_cursor_pk" PRIMARY KEY("user_id","cursor"),
	CONSTRAINT "positive_revision" CHECK ("changes"."cursor" > 0 AND "changes"."version" > 0),
	CONSTRAINT "change_payload" CHECK (("changes"."op" = 'delete' AND "changes"."record" IS NULL)
    OR ("changes"."op" = 'upsert' AND jsonb_typeof("changes"."record") = 'object' AND "changes"."record" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "sessions" (
	"id" text PRIMARY KEY NOT NULL,
	"user_id" text NOT NULL,
	"token" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"ip_address" text,
	"user_agent" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sessions_token_unique" UNIQUE("token")
);
--> statement-breakpoint
CREATE TABLE "transactions" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"wallet_id" varchar(128) NOT NULL,
	"category_id" varchar(128) NOT NULL,
	"title" varchar(250) NOT NULL,
	"note" varchar(500) DEFAULT '' NOT NULL,
	"amount" numeric NOT NULL,
	"currency" varchar(3) NOT NULL,
	"fee" numeric,
	"income" boolean NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"occurred_at" timestamp with time zone NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"needs_review" boolean DEFAULT false NOT NULL,
	CONSTRAINT "transactions_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "transaction_version" CHECK ("transactions"."version" > 0),
	CONSTRAINT "transaction_source" CHECK ("transactions"."source" in ('manual','sms')),
	CONSTRAINT "direction_sign" CHECK ("transactions"."amount" <> 0 AND ("transactions"."amount" > 0) = "transactions"."income"),
	CONSTRAINT "amount_precision" CHECK (abs("transactions"."amount") < 1e18 AND
    scale("transactions"."amount") <= CASE WHEN "transactions"."currency" = 'RWF' THEN 0 ELSE 2 END),
	CONSTRAINT "fee_precision" CHECK ("transactions"."fee" >= 0 AND "transactions"."fee" < 1e18 AND
    scale("transactions"."fee") <= CASE WHEN "transactions"."currency" = 'RWF' THEN 0 ELSE 2 END)
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" text PRIMARY KEY NOT NULL,
	"name" text NOT NULL,
	"email" text NOT NULL,
	"email_verified" boolean DEFAULT false NOT NULL,
	"image" text,
	"timezone" text DEFAULT 'Africa/Kigali' NOT NULL,
	"cursor" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_email_unique" UNIQUE("email"),
	CONSTRAINT "cursor_nonnegative" CHECK ("users"."cursor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "verifications" (
	"id" text PRIMARY KEY NOT NULL,
	"identifier" text NOT NULL,
	"value" text NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "wallets" (
	"user_id" text NOT NULL,
	"id" varchar(128) NOT NULL,
	"version" bigint DEFAULT 1 NOT NULL,
	"deleted_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"name" varchar(250) NOT NULL,
	"currency" varchar(3) NOT NULL,
	CONSTRAINT "wallets_user_id_id_pk" PRIMARY KEY("user_id","id"),
	CONSTRAINT "owner_wallet_currency" UNIQUE("user_id","id","currency"),
	CONSTRAINT "wallet_currency" CHECK ("wallets"."currency" in ('RWF','USD','KES')),
	CONSTRAINT "wallet_version" CHECK ("wallets"."version" > 0)
);
--> statement-breakpoint
ALTER TABLE "accounts" ADD CONSTRAINT "accounts_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "categories" ADD CONSTRAINT "categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "changes" ADD CONSTRAINT "changes_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sessions" ADD CONSTRAINT "sessions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "transactions_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_wallet_currency" FOREIGN KEY ("user_id","wallet_id","currency") REFERENCES "public"."wallets"("user_id","id","currency") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "transactions" ADD CONSTRAINT "own_category_direction" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "wallets" ADD CONSTRAINT "wallets_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "accounts_by_owner" ON "accounts" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "sessions_by_owner" ON "sessions" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "ledger_by_wallet_time" ON "transactions" USING btree ("user_id","wallet_id","occurred_at");--> statement-breakpoint
CREATE INDEX "verification_lookup" ON "verifications" USING btree ("identifier");