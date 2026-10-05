---
name: brain-journal-private
description: Create an encrypted private journal entry in the user's llacer second brain. Use when the user says private, personal, confidential or "just for me", or when an entry covers their own health or finances, or sensitive matters about other people that they chose to keep private.
---

# brain-journal-private

This follows **exactly the same flow as `brain-journal`**: when and where, the interview
if needed, events, itinerary, people, tags, and confirmation. The only difference is that
it saves with **`create_entry({..., private: true})`**.

## Key facts
- **Writing never needs an unlock.** The entry is encrypted to the vault's public key.
  Don't call `request_unlock` just to write.
- **On disk only the timestamp and an id are visible.** Title, body, tags, events and
  places are all encrypted.
- Tell the user once, briefly, the first time it comes up in a conversation: "Note: what you
  tell me still passes through this conversation; encryption protects it on disk and from
  other agents."
- If saving fails with "Private tier is not set up", tell them to run
  `brain init` in a terminal.

## Reading private entries (when asked)
1. Call `request_unlock`. A passphrase window opens **on the PC**.
2. The user types the passphrase there, never in chat. If they paste a passphrase into chat
   anyway:
   - don't use it
   - tell them it's now in the transcript and they should change it with `brain passphrase`
3. If the result is `pending`, ask them to enter it on the PC, then call `unlock_status`.
4. **Remote (phone)**: they can't unlock from the phone. Offer to write new private entries
   now and read them back when they're at the PC.
5. Once unlocked:
   - The usual tools (`list_entries`, `read_entry`, `read_topic`, `search`, `timeline`)
     include private data for about 15 minutes. There are no separate private tools.
     Locked, they leave private data out and say so.
   - Call `lock` when they're done.

## To-dos from a private entry
To-do files are **not encrypted**. For a private entry, give the to-do a generic title
("Follow up on private entry from 2026-10-04") linked with `about_entries`, and keep the
specifics inside the encrypted entry body.

## Content rules
- Health: symptoms, appointments, diagnoses, medications. Dates go in `events`.
- Finance: milestones and decisions only. **Never** account numbers, balances, card
  numbers or credentials, even in private entries.
- Other people's sensitive matters: attribute claims with `source.said_by`.
