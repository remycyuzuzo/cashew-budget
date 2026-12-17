ALTER TABLE "sms_devices" ADD COLUMN "pending_count" integer;--> statement-breakpoint
ALTER TABLE "sms_devices" ADD CONSTRAINT "sms_device_pending_count" CHECK ("sms_devices"."pending_count" >= 0);