# SMS-07 · Payments

## 2026-12-17T00:20:42.808Z | active | claude

- Work · Claimed task.
- Files · Inspect git status including untracked files
- Evidence · Not run on this attempt
- Next · Hold payments on the iPhone until they are sent, without an app. The Shortcut saves each message with its delivery ID, sends what is waiting on every payment, Wi-Fi join and set time, and sets aside messages the server refuses. The phone reports how many are waiting, and the devices page shows that with the last contact.

## 2026-12-17T00:31:44.154Z | done | claude

- Work · Added an optional pending_count to the SMS request, stored per device (migration 0010) and listed with last_used_at. The devices page shows last contact and pending count, and warns after 24 hours. The iPhone guide keeps one file per payment, sends on payment, Wi-Fi join and four set times, and moves refused messages to a failed folder
- Files · backend/src/payments/inbox.ts; backend/src/auth/devices.ts; backend/src/db/schema.ts; backend/drizzle/0010_device_pending_count.sql; contracts/; budget/lib/pages/automations/devices_page.dart; budget/lib/struct/server/models.dart; docs/iphone-shortcut.md
- Evidence · Affected backend tests passed, including validation, replay with the same UUID and a changed count; devices page tests 2/2. The Shortcut steps are not tested on an iPhone
- Next · Test the guide on a real iPhone in QA-06: folder actions, offline queueing, each automation trigger and the count sent as a number
