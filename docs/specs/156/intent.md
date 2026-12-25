# Intent: connect Google and Microsoft accounts in llacer, for any AI model

Issue: ianlee74/llacer#156, split from #153 (item 4).

## Summary
Connect email, calendar and contacts once in llacer, with guided setup, and make them available to
whichever model is in use.

## Type and rationale
Feature: research relies on connectors set up in the user's Claude account, not on accounts
connected in llacer.

## Problem or goal
Gmail and Google Calendar are read through the connectors in the user's Claude account, so they must
be set up there and don't work with an API key. Google Contacts needs a manual vCard export. Outlook
and Exchange email aren't research sources.

## Acceptance hints
- Research settings guide the user through connecting, checking and disconnecting each account.
- Connected sources work with Claude Code and with an API key, with no setup in the AI's own app.
- Changing models needs no reconnection.
- Access is read-only, and credentials are stored securely, never logged and never sent to a model.
- Expired or revoked access shows a clear way to reconnect.
- Existing research progress is kept, without duplicate entries.

## Decisions
The intent's open questions are all settled. The owner answered the first on the issue (2026-12-25): "A". The others
were listed beside it as holding "unless you say otherwise", and the owner changed none.

| Question | Decision |
|---|---|
| Who provides the app registrations? | **A, mixed.** Google: each user's own, with steps in Settings. Microsoft: one llacer registration, made by the owner. Its client id ships in the code. |
| Exchange: Microsoft 365 only, or on-premises too? | Microsoft 365 and Outlook.com. On-premises servers are out of scope. |
| Outlook calendar and contacts, or only email? | All three. They share one sign-in. |
| Should chat use the accounts too? | No, only research. |
| Several accounts per provider? | One per provider in the first version. Stored so that more can be added without moving data. |
| Google first, Microsoft following? | Yes: Google in the first pull request, Microsoft in a second one from the same spec. The issue stays open until the second is merged. |
| Can Gmail and Google Calendar still be read through the Claude account? | Yes, until Google is connected in llacer. |
| How are sign-ins stored? | Encrypted on Windows. On macOS and Linux, in a file only the user can open. It isn't encrypted, and Settings says so. |
