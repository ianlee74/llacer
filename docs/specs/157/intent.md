# Intent: research Git activity through the Git account

Issue: ianlee74/llacer#157, split from #153. Taken from the intent in the issue's body. The issue
has no comments, so **none of its open questions has been answered by the owner yet**.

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
- New repositories are picked up automatically.
- Only the user's own activity is read, as dates and messages, not code.
- Work repositories can still be marked for high-level summaries only, or left out.
- Commits seen both locally and through the account produce one entry.
- Access is read-only, and the credential is never logged or sent to a model.

## Open questions, and what this spec assumes

| Question | Assumed here | Status |
|---|---|---|
| Which hosts? | GitHub.com only, behind a small interface so others can follow | Owner to confirm |
| Replace local folders, or work beside them? | Beside them | Owner to confirm |
| Organization repositories by default? | Listed, but left out until the user picks | Owner to confirm |
| Commits only, or also pull requests, reviews and issues? | Commits only | Owner to confirm |
| How to sign in? | A pasted fine-grained, read-only token | **Owner to decide** ([choices](spec.md#decisions-for-the-owner)) |
