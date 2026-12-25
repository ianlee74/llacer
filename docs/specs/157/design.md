# Design: the Git account in Settings → Research

For the sign-in the owner chose, a pasted token ([spec.md](spec.md#decided-how-the-user-signs-in)). It uses the page's existing
parts (`set-row`, `set-folders`, `linkbtn`, `btn-ghost`, `btn-primary`, `warn`, `error`). Names here are invented.

**Status:** these screens were shown to the owner, who answered only the sign-in question and raised no objection. They
aren't explicitly approved. Changed since then, to match #156's Accounts section:
- *Replace it…* is now **Reconnect…**, and an expired token is worded like an expired Google sign-in.
- The connect form says how the token is stored, and what a token can't reach.
- *Disconnect*'s question uses #156's words for what stays.

Also new: two connections with the same login are told apart by owner, and a token for the wrong owner is refused.

**Beside #156.** #156 adds an **Accounts** section above *Sources* for Google and Microsoft. GitHub stays in the *Git repositories* row, because
its connections belong to that one source and there can be several.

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
another. It can't reach repositories where you're an outside collaborator:
add a folder for those.
The token stays on this PC, encrypted for your Windows account. It isn't
shown again, and is never sent to Claude.
```

- Where tokens aren't encrypted (macOS, Linux, or Windows before #156's sealing; the view's `sealed` says which), the last part is: "The token stays on this
  computer in a file. It isn't encrypted. It isn't shown again, and is never sent to Claude."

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
| Reconnecting with another login | "That's a different account: theo-r, not maya-ortiz. Connect it as a new account instead." |
| Reconnecting with a token for another owner | "This token doesn't reach the repositories read here before. Make it for the same owner, or connect it as a new account." |
| Windows couldn't encrypt it | "Windows couldn't encrypt the token, so it wasn't saved. Try again." |

### Connected

```
Git repositories                     (switch) [Connect GitHub…] [Add a folder…]
Your own commits: …
  GitHub · maya-ortiz                    Choose repositories…  Disconnect
  42 read, 17 left out · token expires Mar 12, 2027
  C:\Demo\repos                                                Remove
```

- With two connections of one login, each name adds whose repositories it lists: "GitHub · maya-ortiz · northwind-labs". More than two owners: "northwind-labs and 2 more".
  The same name is used in *Disconnect*, *Reconnect* and the problems below.
- *Connect GitHub…* becomes **Connect another…**
- Before the first run: "42 to read, 17 left out".
- When repositories of others are left out only by default: "17 left out: choose which to read".
- Within 14 days of the end, in amber: "The token expires Mar 12." with **Reconnect…**
- Once expired, **Reconnect…** takes the place of *Choose repositories…*; *Disconnect* stays.
- *Reconnect…* opens the same form, titled **Reconnect maya-ortiz**, with "Make a new token on GitHub, or renew this one there and paste it." as step 1.

**Disconnect** asks in place: "Stop reading GitHub as maya-ortiz? What research already added stays."
with **Disconnect** and **Cancel**. Afterwards: "Also delete the token at GitHub", with a link to that page.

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

- "GitHub sign-in for maya-ortiz has expired. Research uses only what it read before until you reconnect." with **Reconnect…** Also for a revoked token, or
  one that can't be opened.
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
- The storage text follows `sealed`, both ways.
- Expiry warning, reconnecting, each problem, and *Partly read* rather than *Skipped*.
- The new texts in the Sources list; the existing folder tests still pass.

## Changes to the user docs

- **`SECURITY.md`**: *What it reads* gains the account, commits only, own only. New: which address the token goes to, that only `GET` is used, that llacer can't check whether
  a token can also write, and that *Contents: read* includes code although llacer doesn't request it. The app folder's list gains `credentials/` and `research-git/`. *Not encrypted, by design* gains
  `research-git/` (the user's commit dates and first message lines, private repositories included), and `credentials/`: on macOS and Linux only when tokens are sealed on Windows,
  else everywhere. When they are, the table of what's encrypted gains them, next to #156's sign-ins.
  *Others who can see things → GitHub* now says "Nothing about you is sent" of the update check only, and adds the account's requests.
- **`docs/configuration.md`**: the Research paragraph: GitHub, the three choices, and where each thing is kept.
- **`docs/setup.md`**: connecting GitHub for research inside llacer, step by step, with token renewal, one token per owner, what a token can't reach, organizations' approval, and linking old commit emails. It says that the skill reads folders only.
- **`README.md`**: the Research paragraph names GitHub.
- **`docs/decisions/design-d4-research.md`**: why the server fetches it rather than Claude, the sign-in chosen and the ones turned down, and how references match.
- **`skills/research/SKILL.md`**: a line saying that `scan_local` reads folders only, and that days reviewed through the account aren't offered again.
