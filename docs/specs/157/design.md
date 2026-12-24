# Design: the Git account in Settings → Research

**Needs the owner's approval.** Drawn for sign-in choice A in [spec.md](spec.md#decisions-for-the-owner). It uses the page's existing
parts (`set-row`, `set-folders`, `linkbtn`, `btn-ghost`, `btn-primary`, `warn`, `error`). Names here are invented.

## Settings → Research → Git repositories

### Nothing set up

```
Git repositories                            [Connect GitHub…] [Add a folder…]
Your own commits: dates and messages, not code. Connect GitHub to read
repositories that aren't on this PC; add folders for work that isn't
pushed or merged yet.
```

Outside the desktop app the folder field stays where it is, below the text.

### Connect GitHub (opens in the row; the button is hidden meanwhile)

```
Connect GitHub
1. Make a token on GitHub (link: "Open GitHub's token page").
   Repository access: All repositories, so new ones are included.
   Permissions: Contents, Read-only. Nothing else.
2. Paste it here.

Token  [ github_pat_…                    ]   [Connect] [Cancel]

A token covers one owner: you, or one organization. Connect again for
another. It's saved on this PC, isn't shown again, and is never sent to Claude.
```

- The field is of type `password`, without autocomplete. It's emptied on success and on Cancel.
- While it checks: both buttons are disabled and *Connect* reads **Connecting…**
- Focus goes to the field on opening, back to *Connect GitHub…* on Cancel, and to the new account's *Choose repositories…* on success.

Errors, under the field, with `role="alert"`:

| When | Text |
|---|---|
| A classic, CLI or app token | "That token can usually change your repositories. Make a fine-grained one, which starts with github_pat_." |
| Something else | "That isn't a GitHub token. It starts with github_pat_." |
| Refused by GitHub | "GitHub doesn't accept this token. Check that you copied all of it and that it hasn't expired." |
| No repositories | "This token can't see any repositories. Check its repository access; an organization may have to approve it first." |
| GitHub can't be reached | "Couldn't reach GitHub. Try again." |
| Replacing with another login | "This token is for theo-r, not maya-ortiz. Connect it as a new account instead." |

### Connected

```
Git repositories                     (switch) [Connect GitHub…] [Add a folder…]
Your own commits: …
  GitHub · maya-ortiz                    Choose repositories…  Disconnect
  42 read, 17 left out · token expires Mar 12, 2027
  C:\Demo\repos                                                Remove
```

- *Connect GitHub…* becomes **Connect another…**
- Before the first run: "42 to read, 17 left out".
- When repositories of others are left out only by default: "17 left out: choose which to read".
- Within 14 days of the end: "The token expires Mar 12. **Replace it…**"
- *Replace it…* opens the same form, titled **Replace the token for maya-ortiz**.

**Disconnect** asks in place: "Stop reading GitHub as maya-ortiz? What's in your journal stays. The token is deleted here; delete it on GitHub too."
with **Disconnect** and **Cancel**.

### Choose repositories (opens under the account)

```
What research reads as maya-ortiz
New repositories follow their owner's choice.
[ Find a repository…            ]

maya-ortiz (you)              [Include         ▾]
  robot-arm                   [Include         ▾]
  garden-notes      private   [Leave out       ▾]
northwind-labs                [Leave out       ▾]
  billing-api       private   [Same as owner   ▾]
                                                 [Done]
```

- An owner's list: **Include**, **High-level only**, **Leave out**. A repository's adds **Same as northwind-labs**, its default, first.
- Each list is labelled "What to read of <name>". A change is saved at once.
- Under *High-level only*: "Research says what you worked on, without details. Claude still gets the commit messages."
- Repositories show 50 at a time, with **Show more**. Loading: "Loading repositories…". Failed: the reason, and **Try again**.
- Marks after a name: `private`, `fork`, `archived`.

### Problems

Shown as the row's `warn` text:

- "GitHub no longer accepts the token for maya-ortiz (expired or revoked)." with **Replace it…**
- "GitHub asked llacer to wait until 2:20 PM. The other repositories are read next time."
- "Couldn't reach GitHub. What was read before is still used."
- "3 repositories couldn't be read through maya-ortiz."
- "This folder isn't there now: D:\Code. The rest was read."

## The Research tab

| Place | Now | New |
|---|---|---|
| Sources, git not set up | Add a folder with repositories | Connect GitHub, or add a folder |
| Sources, git on | `C:\Demo\repos · reviewed back to Mar 2024` | `GitHub · 1 folder · reviewed back to Mar 2024` (each part only if there is one) |
| Sources, some of it couldn't be read | Skipped | Partly read |
| While syncing | | Reading your repositories · 12 of 42 repositories checked |

Cards and entries don't change. A find still says "1 day of commits".

## Other devices

Settings → Research is on the PC only, so a phone sees none of this.

## Web tests

- Connect: the call, the emptied field, each server error as an alert, Cancel.
- The token is never in the page's text after connecting.
- An account with no folder shows the switch; disconnecting asks first.
- Choices save for an owner and a repository, and *Same as* sends null.
- Expiry warning, replacing, each problem, and *Partly read* rather than *Skipped*.
- The new texts in the Sources list; the existing folder tests still pass.

## Changes to the user docs

- **`SECURITY.md`**: *What it reads* gains the account, commits only, own only. New: which address the token goes to, that only `GET` is used, that llacer can't check whether
  a token can also write, and that *Contents: read* includes code although llacer doesn't request it. The app folder's list gains `credentials/` and `research-git/`; *Not encrypted, by design* gains both.
  *Others who can see things → GitHub* now says "Nothing about you is sent" of the update check only, and adds the account's requests.
- **`docs/configuration.md`**: the Research paragraph: GitHub, the three choices, and where each thing is kept.
- **`docs/setup.md`**: connecting GitHub for research inside llacer, step by step, with token renewal, organizations' approval, and linking old commit emails. It says that the skill reads folders only.
- **`README.md`**: the Research paragraph names GitHub.
- **`docs/decisions/design-d4-research.md`**: why the server fetches it rather than Claude, the sign-in chosen and the ones turned down, and how references match.
- **`skills/research/SKILL.md`**: a line saying that `scan_local` reads folders only, and that days reviewed through the account aren't offered again.
