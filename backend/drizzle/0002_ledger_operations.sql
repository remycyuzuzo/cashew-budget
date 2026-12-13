CREATE TABLE "operations" (
	"user_id" text NOT NULL,
	"id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"cursor" bigint NOT NULL,
	CONSTRAINT "operations_user_id_id_pk" PRIMARY KEY("user_id","id")
);
--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "operations" ADD CONSTRAINT "operations_user_id_cursor_changes_user_id_cursor_fk" FOREIGN KEY ("user_id","cursor") REFERENCES "public"."changes"("user_id","cursor") ON DELETE cascade ON UPDATE no action;