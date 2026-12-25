# Design

Settings → Research, on the PC llacer runs on. A new **Accounts** section comes first, above **Sources**. Setup opens
inside the page, not in a pop-up. So it works in the browser and in the desktop app, whether Settings has a window of its
own (today) or opens in the main window (#154).

Microsoft's row and sources appear only with the second pull request.

## Accounts: the row for each provider

```
ACCOUNTS
Google                                                    [ Connect… ]
Gmail, Google Calendar and Google Contacts, for any AI model.

Microsoft                                                 [ Connect… ]
Outlook email, calendar and contacts: Outlook.com and Microsoft 365.
```

| State | Text under the name | Buttons |
|---|---|---|
| Not connected | As above | **Connect…** |
| Connected | `maya@example.com` · Read-only | **Check**, **Disconnect** |
| Checking | Checking… | (off) |
| Check passed | Working: Gmail, Calendar, Contacts | **Check**, **Disconnect** |
| One service fails | Gmail: Turn on the Gmail API in your Google Cloud project. | **Check**, **Disconnect** |
| Expired or revoked | Google sign-in has expired. Research skips it until you reconnect. (amber) | **Reconnect**, **Disconnect** |

Under the section, in small print:
- Windows: "llacer can only read. Sign-ins are encrypted for your Windows account and stay on this PC."
- macOS and Linux: "llacer can only read. Sign-ins stay on this computer in a file only your user account can open. It isn't encrypted."

**Disconnect** asks in the row: "Stop reading this account? What research already added stays." **Disconnect** / **Cancel**.
Afterwards, for Microsoft or when Google couldn't be told: "Also remove llacer at Google" (or Microsoft), with a link to that page.

## Connecting Google
A panel opens under the row. The step number shows, and **Back** and **Cancel** are always there. Registration
steps show only the first time.

**Step 1 of 4: What may research read?**
Ticked at the start: ☑ Gmail ☑ Google Calendar ☑ Google Contacts. **Next** is off when none is ticked. "You can turn each one off
later." The ones ticked are switched on once the account is connected.

**Step 2 of 4: Make your Google registration** (about 10 minutes, once)
"Google asks each app to be registered. This one is yours alone, and it's free." Each step has a link that opens the right page:
1. Create a project in Google Cloud.
2. Turn on the APIs you ticked: Gmail API, Google Calendar API, People API. (Only those ticked are listed.)
3. Set up the consent screen. Choose **External**, or **Internal** for a Google Workspace account.
4. **Publish the app.** "Don't leave it in Testing: Google would sign you out every 7 days."
5. Create a client of the type **Desktop app**.

**Step 3 of 4: Paste its id and secret**
Fields **Client ID** and **Client secret** (hidden while typing). A wrong form says: "That isn't a Google client ID. It ends in
.apps.googleusercontent.com."

**Step 4 of 4: Sign in**
Button **Sign in with Google**, which opens the browser. "Google will say it hasn't verified this app. It's the one you just
made: choose Advanced, then go on." Then "Waiting for you in the browser…", with **Open it again**.

Someone whose registration is already saved sees only steps 1 and 4, and a link, "Use a different registration".

| How it ends | What shows |
|---|---|
| Connected | The panel closes, the row shows the address, and a check starts |
| Refused at Google | "Google didn't give access. Nothing was saved." **Try again** |
| One service unticked at Google | Connected. Its source says "Not allowed. Reconnect to allow it." |
| Over 10 minutes | "That sign-in ran out." **Try again** |
| Wrong secret | "Google didn't accept the client secret." Back to step 3 |

**The browser's page** says "Connected. You can close this tab and go back to llacer." or "That didn't work. Go back to llacer
and try again." It gives no other details.

## Connecting Microsoft
Two steps: **What may research read?** and **Sign in with Microsoft**. There's nothing to register, since
llacer's own registration is built in.

When an organization blocks it: "Your organization's admin has to approve llacer. Ask them, then try again."

## Sources
Names: Gmail, Google Calendar, Google Contacts, Outlook email, Outlook calendar, Outlook contacts, then Git repositories, Photos,
Documents, and **Contacts file** (was "Contacts"). Outlook's rows show only while Microsoft is connected. Google Contacts shows
only while Google is connected.

| Source and state | Note | Switch |
|---|---|---|
| Any account source, connected | "Read-only, from maya@example.com. Works with any AI model." | On or off |
| Contacts from an account | "Read-only, from maya@example.com. Goes into your contact records without an AI reading it." | On or off |
| Account expired | The same, and in amber "Google sign-in has expired." with **Reconnect** | Stays as it was |
| Gmail or Calendar, not connected | "Through your Claude account, so only with Claude Code. Connect Google above to use any AI model." | On or off |
| The same, with only an API key | "Not available through your Claude account without Claude Code. Connect Google above to use it with an API key." | Off, unless it was on |

- The small print under Sources becomes: "What a source gives goes to the AI model you use, to be summarized, like what you write in
  a chat, and nowhere else. Contacts aren't sent."
- "Gmail and Calendar still need Claude Code." comes off the API-credit switch once Google is connected. Until then it says "Gmail and
  Calendar need a connected Google account for this."

**The Research tab** shows the same names. An expired account reads "Skipped", with "Google sign-in has expired: reconnect in
Settings". Sources that aren't set up say "Connect Google in Settings".

## Accessibility and small screens
- Each row is a labelled group, and buttons name their provider ("Reconnect Google").
- The panel takes the focus when it opens and gives it back when it closes. Steps and results are announced (`role="status"`), errors as alerts.
- Phones and other devices don't get this page, as today.

## User documentation
| File | Change |
|---|---|
| `docs/setup.md` | A new part, "Connect Google", with the steps above. The second pull request adds "Connect Microsoft". "llacer has no Google credentials of its own" comes out. Claude's connectors stay, as the other way for Gmail and Calendar |
| `SECURITY.md` | Research: what's read by which route, read-only by scope and by code, where it goes, what a connected account's job can do. The table of what's encrypted (DPAPI) and the list of what isn't (macOS, Linux). `accounts.json` in the app folder. The callback route in the listener table. Google under "Others who can see things", and Microsoft with the second pull request |
| `docs/configuration.md` | `accounts.json`, and the Research entry. There are no new environment variables |
| `docs/container.md` | Accounts can't be connected in a container |
| `README.md` | The sentence about Gmail and Calendar "through your Claude account" |
| `docs/decisions/0156-connected-accounts.md` | New: the decisions, what they override, what was turned down |
| `docs/decisions/design-d4-research.md` | A link to it, where Google's API was turned down |
