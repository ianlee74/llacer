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

## Open questions
The issue had no comments when this was written, so **none of these is answered**. The spec uses the
assumption beside each one. The first needs the owner before the build starts.

| Question | Assumed in the spec |
|---|---|
| Who provides the app registrations? | **Owner to decide.** Google: each user's own. Microsoft: one llacer registration, made by the owner. |
| Exchange: Microsoft 365 only, or on-premises too? | Microsoft 365 and Outlook.com. On-premises servers are out of scope. |
| Outlook calendar and contacts, or only email? | All three. They share one sign-in. |
| Should chat use the accounts too? | No, only research. |
| Several accounts per provider? | One per provider in the first version. Stored so that more can be added without moving data. |
| Google first, Microsoft following? | Yes: Google in this issue's first pull request, Microsoft in a second one from the same spec. |
