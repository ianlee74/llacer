# Intent: research Git activity through the Git account

Issue: ianlee74/llacer#157, split from #153. This is the intent in the issue's body, updated with the
owner's reply of 2026-12-25.

## Summary

Let research find the user's Git activity by connecting a hosting account, instead of depending on
local folders alone.

## Type

Feature: a new way to read an existing source.

## Problem

Research looks for checkouts in the folders the user adds and runs `git log` in each. A parent folder
covers repositories up to three levels down, but those that aren't cloned on this PC, or sit
elsewhere, are missed. An account connection could cover them all at once.

## What was agreed (the acceptance hints)

- Connecting one account covers its accessible repositories, without adding each one.
  **Only partly met with the chosen sign-in:** a token covers one owner (the user, or one organization), and can't
  reach repositories where the user is an outside collaborator. The owner was told this before choosing.
- New repositories are picked up automatically.
- Only the user's own activity is read, as dates and messages, not code.
- Work repositories can still be marked for high-level summaries only, or left out.
- Commits seen both locally and through the account produce one entry.
- Access is read-only, and the credential is never logged or sent to a model.

## Open questions, and how they were settled

The owner was asked three things on the issue: the sign-in (A, B or C), whether the defaults are right, and
whether the screens are approved. The whole reply was "A".

| Question | Settled as | How |
|---|---|---|
| How to sign in? | A: a pasted fine-grained, read-only token | **Decided by the owner** ([reasons](spec.md#decided-how-the-user-signs-in)) |
| Which hosts? | GitHub.com only, behind a small interface so others can follow | Shown to the owner, no objection |
| Replace local folders, or work beside them? | Beside them | Shown to the owner, no objection |
| Organization repositories by default? | Listed, but left out until the user picks | Shown to the owner, no objection |
| Commits only, or also pull requests, reviews and issues? | Commits only | Shown to the owner, no objection |
| The screens in [design.md](design.md) | As drawn | Shown to the owner, no objection. Not explicitly approved |
