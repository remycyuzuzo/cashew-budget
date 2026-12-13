CREATE TABLE "login_attempts" (
	"key" text PRIMARY KEY NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"attempts" integer NOT NULL
);
--> statement-breakpoint
CREATE INDEX "attempt_expiry" ON "login_attempts" USING btree ("expires_at");