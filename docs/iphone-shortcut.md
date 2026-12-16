# Connect an iPhone Shortcut

These steps have not been tested on a real iPhone yet. QA-06 covers that. Action names can differ between iOS versions. Use a made-up message until every step works, and keep real tokens and messages out of this repository.

## 1. Create a device

Open **SMS devices** in the budget and add a device. Enter the sender exactly as Messages shows it and choose the wallet. Copy the address and the token. The token appears only once. If you lose it, revoke the device and add another.

## 2. Build the "Send payment" shortcut

The shortcut saves each request to a file before sending it, so a failed delivery can be repeated with the same ID.

1. Receive **Text** as input.
2. Create a delivery ID. Use **Generate UUID** if your iOS version has it. Otherwise build one with **Random Number** and **Text** in the form `xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx`, using only `0-9` and `a-f`.
3. Use **Format Date** on the current date with ISO 8601 and the time included.
4. Create a **Dictionary** with exactly these four text entries.

   | Key | Value |
   |---|---|
   | `delivery_id` | The ID from step 2 |
   | `sender` | The sender entered for the device, such as `MoMo` |
   | `received_at` | The date from step 3, for example `2026-12-10T17:20:00+02:00` |
   | `message` | The shortcut input |

5. **Save File** as `Cashew/pending/<delivery ID>.json` with "Ask Where to Save" off.
6. Run the **Resend payments** shortcut below.

## 3. Build the "Resend payments" shortcut

1. **Get Contents of Folder** for `Cashew/pending`, then **Repeat with Each** file.
2. **Get Dictionary from Input** on the file.
3. **Get Contents of URL** with the device address. Use method `POST`, the header `Authorization` set to `Bearer <token>`, and a **JSON** request body with the same four entries read from the file. Do not create a new ID or date.
4. If the response contains `receipt_id`, **Delete File** with confirmation off. Otherwise leave the file for the next run.

Sending the same file twice is safe. The server returns the original receipt.

## 4. Add the automation

In **Automation**, add a **Message** trigger for the sender. Add a phrase that only payment confirmations contain, such as `Your payment of`. Choose **Run Immediately** and run **Send payment** with the message as input.

## 5. Test

1. Run **Send payment** by hand with the [made-up message](development-plan.md#reference-case-for-every-team). The device shows its last message, and refreshing the budget shows one expense.
2. Turn on airplane mode and send another made-up message with a different `TxId`. The file stays in `pending`. Turn airplane mode off and run **Resend payments**. One expense appears.
3. Run **Resend payments** again from your Home Screen whenever a payment is missing.

## If a file stays in `pending`

| Response | Meaning |
|---|---|
| `unauthorized` | The token is wrong, expired or revoked. Add a new device. |
| `forbidden` | The sender does not match the one entered for the device. |
| `delivery_conflict` | The ID was already used for different content. Delete the file and send the message again. |
| `invalid_input` | A field is missing or malformed, or the message contains a one-time code. |
| `rate_limited` | More than 60 requests in five minutes. Wait, then resend. |
| `unavailable` | The server could not save it. Resend later. |
