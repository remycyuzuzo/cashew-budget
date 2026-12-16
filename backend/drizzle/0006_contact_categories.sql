CREATE TABLE "contact_categories" (
	"user_id" text NOT NULL,
	"contact_id" varchar(128) NOT NULL,
	"income" boolean NOT NULL,
	"category_id" varchar(128) NOT NULL,
	CONSTRAINT "contact_categories_user_id_contact_id_income_pk" PRIMARY KEY("user_id","contact_id","income")
);
--> statement-breakpoint
ALTER TABLE "classification_rules" ADD COLUMN "deleted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "contact_categories" ADD CONSTRAINT "contact_categories_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_categories" ADD CONSTRAINT "contact_category_parent" FOREIGN KEY ("user_id","contact_id") REFERENCES "public"."contacts"("user_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "contact_categories" ADD CONSTRAINT "contact_category_owned" FOREIGN KEY ("user_id","category_id","income") REFERENCES "public"."categories"("user_id","id","income") ON DELETE no action ON UPDATE no action;