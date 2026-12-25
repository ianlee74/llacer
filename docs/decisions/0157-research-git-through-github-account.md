# 0157: Research Git activity through a GitHub account

Issue #157. **Built:** in Settings → Research → Git repositories the user connects GitHub.com with a pasted token, and research inside llacer reads their own commits there, beside or instead of folders. Each owner or repository is set to *Include*, *High-level only* or *Leave out*; new repositories follow their owner. Code: `src/core/git-hosts.ts` (requests), `src/core/git-remotes.ts` (which repository a checkout is), `src/core/credentials.ts` (tokens), `src/server/git-accounts.ts` (connections, choices, cache), `scanGit` in `src/core/research.ts`, `web/src/GitAccounts.tsx`. More on how it fits research: [design-d4-research](design-d4-research.md).

**Decisions and why** (the owner chose the sign-in; the other defaults and the screens were shown without objection, not explicitly approved)
- **Sign-in: a fine-grained token.** GitHub itself can keep it read-only, and there's nothing to register. The price: one token per owner, it expires, and it can't reach repositories where the user is an outside collaborator, so "one account covers everything" is only partly met. llacer can't check what a token may do; the form and docs say what to pick.
- **llacer's server fetches, not Claude.** Only `GET`, only to a few paths on api.github.com. It keeps commit SHAs, dates and first message lines. The token never goes to Claude, logs, errors or the web app, and the routes work on this PC only.
- **Beside folders.** The account shows only the default branch; unpushed, unmerged and local-only work is only in a folder.
- **Other owners' repositories are left out until chosen**, because commit messages go to Anthropic. A picked *Leave out* also covers that repository's checkouts; the default doesn't, so connecting stops nothing that was read before. If two connections reach one repository, the strictest explicit choice wins.
- **One item per repository and day.** Checkouts are matched by remote, else by a shared commit. Ledger lines carry every reference (`also`, `same_as`), including GitHub's id, which survives a rename, so days reviewed from a folder aren't offered again. If a folder is gone, its name decides, but only when that's unambiguous.
- **A cache in `research-git/`, updated once per run**, because looking back in small batches would otherwise ask GitHub for everything each time. A rate limit stops that login until a later run; what was read before is still used, and the Research tab says "Partly read".
- **Tokens are plain text for now**, in `credentials/`, readable by the user's account only where the system supports that. The sealing planned in #156 isn't on main, and a second version of it wasn't wanted. Follow-up: seal them in `credentials.ts` once #156 lands.
- **GitHub being unreachable or limiting requests is a 409** when connecting: the web app reads 5xx as llacer itself being down.

**Turned down:** the GitHub CLI's login (it can usually write too); a GitHub App (someone must register and maintain it; it can come later behind the same interface); a connector for Claude (it would hand over the sign-in and more than commits). Left out of scope: other hosts, pull requests, reviews and issues, other branches through the account, and account reading in the `research` skill.

**Not verified**
- No real token or real GitHub was used; the tests use a fake one. GitHub's docs couldn't be opened, so these are from memory: what a fine-grained token's repository list returns, the least permissions needed, the expiry header, the token page link, and whether `since` goes by commit date (hence a 90-day overlap and a full read every 30 days).
- The new screens weren't looked at in a browser. Tests, type checks and the web build passed (server: 516 passed, 2 skipped; web: 147 passed).
