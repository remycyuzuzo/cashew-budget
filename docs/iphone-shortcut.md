# Connect an iPhone Shortcut

These steps have not been tested on a real iPhone yet. QA-06 covers that. Action names can differ between iOS versions. Use a made-up message until every step works, and keep real tokens and messages out of this repository.

## 1. Create a device

Open **SMS devices** in the budget and add a device. Enter the sender exactly as Messages shows it and choose the wallet. Copy the address and the token. The token appears only once. If you lose it, revoke the device and add another.

## 2. Build the "Send payment" shortcut

The shortcut saves each payment to a file before sending it. If the phone is offline, the file waits and is sent later with the same ID. No extra app is needed.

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
6. **Run Shortcut** for **Send pending**, below.

Each payment has its own file. A failure cannot damage the others, and the message needs no special formatting.

## 3. Build the "Send pending" shortcut

Create a `failed` folder next to `pending` first.

1. **Get Contents of Folder** for `Cashew/pending`, then **Repeat with Each** file. Steps 2 to 7 go inside the repeat.
2. **Get Dictionary from Input** on the file.
3. **Get Contents of Folder** for `Cashew/pending` again, then **Count** the items, then **Calculate** that number minus 1. This is what is still waiting after this file.
4. **Get Contents of URL** with the device address. Use method `POST`, the header `Authorization` set to `Bearer <token>`, and a **JSON** request body:
   - The four text entries, read from the file. Do not create a new ID or date.
   - `pending_count`, with the type **Number**, set to the result of step 3.
5. **Get Text from Input** on the response.
6. **If** the text contains `receipt_id`, **Delete File** with confirmation off.
7. **Otherwise**, use **Match Text** with `delivery_conflict|invalid_input|too_large|forbidden`. If there is a match, **Move File** to `Cashew/failed`. If not, do nothing, and the file waits for the next run.

Sending the same file twice is safe, even if two runs overlap. The server recognizes the ID and returns the original receipt. Without a connection, step 4 stops the shortcut and every remaining file stays in `pending`.

## 4. Add the automations

In **Automation**, add each of these and choose **Run Immediately**.

| Trigger | Runs | Why |
|---|---|---|
| **Message** from the sender, containing a phrase that only payment confirmations have, such as `Your payment of` | **Send payment**, with the message as input | Saves the payment, then sends everything waiting |
| **Wi-Fi**, when joining any network | **Send pending** | Sends as soon as you are back online |
| **Time of Day**, daily at 08:00, 13:00, 18:00 and 22:00 (four automations) | **Send pending** | Catches anything still waiting |

## 5. Test

1. Run **Send payment** by hand with the [made-up message](development-plan.md#reference-case-for-every-team). The device shows its last message and "0 pending", and refreshing the budget shows one expense.
2. Turn on airplane mode, with Wi-Fi off, and send two made-up messages with different `TxId` values. Both files stay in `pending`. Turn airplane mode off and join Wi-Fi. Two expenses appear, and the folder is empty.
3. Copy a file from `pending` before it is sent, send it, then put the copy back and run **Send pending** again. The copy disappears, and there is still one expense.
4. Run **Send pending** from your Home Screen whenever a payment is missing.

## What it cannot do

- **Phone off or restarted** · A message that arrives then may not start the automation. Compare your messages with the budget afterwards and run **Send payment** by hand for any that is missing.
- **Skipped automations** · iOS can delay or skip them, for example in Low Power Mode. The next run sends what was saved, but a message whose own automation was skipped was never saved.
- **What the budget can see** · "Last seen" and the pending number are from the last time the phone connected. While the phone is offline, the number does not grow. Nothing is sent when nothing is waiting, so a warning after 24 quiet hours can be normal.
- **Privacy** · Files in `pending` and `failed` hold the message as plain text on your phone, and in iCloud if you save them there.

## If a payment is not sent

| Response | File | What to do |
|---|---|---|
| `unauthorized` | Stays in `pending` | The token is wrong, expired or revoked. Add a new device and change the token in **Send pending**. |
| `rate_limited` | Stays in `pending` | More than 60 requests in five minutes. It is sent on a later run. |
| `unavailable` | Stays in `pending` | The server could not save it. It is sent on a later run. |
| `forbidden` | Moves to `failed` | The sender does not match the one entered for the device. |
| `delivery_conflict` | Moves to `failed` | The ID was already used for different content. Run **Send payment** with the message again. |
| `invalid_input`, `too_large` | Moves to `failed` | A field is missing or malformed, the text is too long, or the message contains a one-time code. |

After fixing the cause, move the file back to `pending`, or delete it if you do not need it.
