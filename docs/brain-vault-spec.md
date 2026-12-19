# Brain Vault specification

Version 0.3 (draft)

A **Brain Vault** is a folder of plain markdown files that holds what a person or an
organization knows. People read it in any markdown editor (it is a valid Obsidian vault). Apps
read and write it directly. AI tools such as Claude Code or ChatGPT can open the folder and
answer questions from it without a special connector.

This document covers only the **architecture**: how a vault is structured, described, indexed
and safely shared. It says nothing about what the vault is organized around. A personal vault
might be organized by time and by people; a company vault by department. Those choices belong to
a **profile**: a document that inherits everything here and defines the vault's folders, the
kinds of records it holds and their fields.

The words MUST, SHOULD and MAY are used as in RFC 2119.

## 1. Goals

1. **Plain files are the truth.** Every fact lives in a human-readable file. Indexes,
   databases and caches are derived and can be rebuilt; none are needed to read the vault.
2. **Readable cold.** A person or AI tool that has never seen the vault finds its way from the
   root `AGENTS.md` alone, without reading code or a separate manual.
3. **Cheap to navigate.** A tool can narrow a question to the right folder by reading a few
   short files, then to the right file by listing names and searching, without opening
   everything. Every level costs a small, predictable amount to read.
4. **Safe to share.** Several apps, a sync client and people editing by hand can all write the
   same vault without losing each other's work.
5. **Any organization.** The structure works whether the top level is departments, clients,
   years, life areas or anything else.

## 2. Terms

| Term | Meaning |
|---|---|
| **vault** | the root folder and everything in it |
| **area** | a top-level folder: a department, a client, a life domain. The profile or the owner chooses them. |
| **collection** | a folder that holds records of one kind, named one way (for example `sales/accounts/`) |
| **record** | a markdown file holding one subject: one account, one meeting, one policy, one person |
| **attachment** | a non-markdown file (PDF, spreadsheet, image) stored in the vault |
| **guide** | an `AGENTS.md` file: hand-written, stable instructions for a folder |
| **index** | an `_index.md` file: a generated list of what a folder holds |
| **app folder** | a hidden folder (`.<app>/`) where one app keeps its own state |
| **profile** | a document that inherits this specification and defines a kind of vault |

## 3. Layout

```
<vault>/
  AGENTS.md                 root guide (required)
  CLAUDE.md                 points at AGENTS.md (recommended)
  _index.md                 generated map of the areas (recommended)
  <area>/
    AGENTS.md               what this area is and how it is organized
    _index.md               generated list of its folders and records
    <collection>/
      AGENTS.md             the record kind, naming and fields of this collection
      _index.md
      <record>.md
      <attachment>.pdf
      <attachment>.pdf.md   sidecar describing the attachment
  .<app>/                   one app's private state
```

Example, a company vault:

```
<vault>/
  AGENTS.md
  engineering/  AGENTS.md  _index.md  decisions/  runbooks/  projects/
  finance/      AGENTS.md  _index.md  policies/   reports/
  sales/        AGENTS.md  _index.md  accounts/   meetings/
  people/       AGENTS.md  _index.md
```

### 3.1 Folders

- Folder names are lowercase ASCII slugs (§5.2): `customer-success`, not `Customer Success`.
- **Areas and collections are chosen by the profile or the owner.** Tools MUST NOT assume any
  folder exists. A folder a vault doesn't use yet MAY be absent.
- **Nesting:** keep the tree shallow, about four levels below the root at most, so a path still
  says what a file is.
- **One home per record.** A record lives in exactly one folder. Something that belongs to
  several areas lives in one and is linked from the others (§7), never copied.
- **Partition large folders.** A folder SHOULD hold no more than about 300 records directly. Past
  that, split it into subfolders by something stable, such as year (`2026/`), month (`2026/03/`)
  or first letter. The collection's guide says how.

### 3.2 App folders

- Each app keeps its private state (settings, caches, edit history, trash, queues) in one folder
  at the root named `.<app>/`.
- Other tools MUST NOT read an app folder as content and SHOULD NOT write inside another app's
  folder.
- Hidden folders are skipped by search tools by default, which keeps old versions and trashed
  copies out of answers.

### 3.3 Encrypted files

A file whose name ends in `.age` (or another suffix the profile declares) is encrypted. A tool
that can't decrypt it MUST leave it unchanged and MUST NOT try to recreate it.

## 4. Records

### 4.1 Format

- UTF-8 text, LF line endings when written. Readers MUST accept a byte-order mark and CRLF.
- Optional YAML front matter between two `---` lines, then the **body** in CommonMark markdown.
- Front matter uses the YAML 1.2 **core** schema.

### 4.2 Common fields

The profile defines each record kind's fields. These names have the same meaning in every
vault:

| Field | Meaning |
|---|---|
| `id` | a stable ID that never changes, even when the file is renamed or moved (§5.1) |
| `kind` | the record kind: `account`, `decision`, `meeting`, `person`… The profile lists them. |
| `title` | display name |
| `summary` | **one line** saying what this record is. Indexes are built from it. |
| `tags` | tag slugs (§7.3) |
| `created` | when the record was written (timestamp) |
| `updated` | when it last changed (timestamp) |
| `sources` | where the facts came from: `[{type, ref, title?}]` |

- Every record SHOULD have `id`, `kind`, `title`, `summary`, `created` and `updated`.
- `summary` is what makes the vault cheap to navigate. Write it for a reader who sees only this
  line in a list: *"Acme Corp — manufacturing customer since 2021, renewal due 2027-03"*, not
  *"Account record"*.

### 4.3 Shaping records for readers

- **One subject per file.** A file about one account, one decision or one meeting is easy to find,
  link and keep current. Avoid catch-all files.
- **Keep files readable in one go.** Aim for under about 500 lines. Split longer material into
  linked records or a subfolder.
- **Put the answer first.** Open the body with the main facts; history and detail follow.
- **Use headings** that say what follows (`## Renewal terms`, not `## Notes 2`), so a tool can
  jump to a section.
- **Say dates and names in full.** Write `2026-03-04` and `Sam Lee`, not "last Tuesday" and
  "Sam". A record is often read alone, out of context.

### 4.4 Attachments

A tool can't search a PDF or a spreadsheet the way it searches markdown. Each attachment SHOULD
have a **sidecar** record next to it, named for the attachment plus `.md`
(`q3-report.pdf` → `q3-report.pdf.md`), with `title`, `summary`, `created` and the key facts
or an outline of what the file contains. Indexes list the sidecar, not the binary file.

## 5. Identity and names

### 5.1 IDs

- IDs SHOULD be [ULIDs](https://github.com/ulid/spec): 26 uppercase Crockford base32
  characters (`0123456789ABCDEFGHJKMNPQRSTVWXYZ`), sortable by creation time.
- An ID MUST be unique in the vault.
- Links that must survive renames use IDs. Links meant for people use names (§7).

### 5.2 Slugs

A **slug** is a file-name-safe name made from a title:

1. Unicode NFKD-normalize, then remove combining marks (é → e).
2. Lowercase.
3. Remove apostrophes (`'` and `’`).
4. Replace each run of characters outside `a-z0-9` with one `-`.
5. Trim `-` from both ends, cut to the length limit (60 unless the profile says otherwise),
   trim a trailing `-` again.
6. If nothing is left, use `untitled`.

`"Café d'Amélie — Paris"` → `cafe-damelie-paris`.

### 5.3 File names

- A record's file name is `<slug>.md`, or `<stamp>_<slug>.md` in a collection filed by date.
- **Make names say what the file is.** `acme-corp.md`, `2026-03-04_pricing-decision.md`. A tool
  often decides what to open from the name alone.
- When a name is taken in its folder, add `-2`, `-3`, … before the extension.
- The profile says whether names must be unique **in the folder** (the default) or **across the
  whole vault** (which lets a link name a record without its folder, §7.1).
- **Stable names.** Renaming breaks links that use the name. Tools SHOULD avoid renaming;
  front matter is the truth when a name and a field disagree.

### 5.4 Date stamps

A collection filed by date names its files `<stamp>_<slug>.md`, where the stamp is the date with
colons removed, so names sort in time order:

| Date                          | Stamp                    |
|-------------------------------|--------------------------|
| `2026`                        | `2026-01-01T000000`      |
| `2026-03`                     | `2026-03-01T000000`      |
| `2026-03-04`                  | `2026-03-04T000000`      |
| `2026-03-04T14:32:00-05:00`   | `2026-03-04T143200-0500` |

Missing parts are filled with `01` and `00`; a time-zone offset is kept without its colon. A
profile MAY use the plain date (`2026-03-04_`) when times aren't needed.

## 6. Dates and times

- Timestamps are local wall-clock time with the UTC offset: `2026-10-04T14:32:00-05:00`.
- A date MAY be partial: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`.
- When a date is uncertain, a `<field>_precision` field MAY say how: `exact`, `day`, `week`
  (±3 days), `month`, `year`, `decade` or `approx`.

## 7. Links and tags

### 7.1 Links in the body

- Use wikilinks: `[[target]]` or `[[target|label]]`, optionally `[[target#heading]]`.
- The target is a vault-relative path without `.md` (`[[sales/accounts/acme-corp]]`), or a bare
  file name (`[[acme-corp]]`) when names are unique across the vault. Obsidian follows both.
- A link to something that doesn't exist yet is allowed: it marks a record worth writing.

### 7.2 Links in front matter

- A field that points to another record holds the same target form as a wikilink, without the
  brackets: `owner: people/sam-lee`, or `owner: sam-lee` when names are unique across the vault.
  Plain text, not `[[…]]`, so YAML stays clean.
- **Relations** between records: `relations: [{kind, with}]`, where `with` is the other record and
  `kind` is what that record is **to this one**. `{kind: manager, with: people/sam-lee}` on a
  person means Sam is their manager. Store each relation on one side only; the inverse is
  implied.

### 7.3 Tags

- Tags are slugs: `q3-launch`, not `Q3 Launch` or `#q3-launch`.
- Tags MAY form a hierarchy (`emea` under `sales-regions`), so filtering by a parent includes its
  children. The hierarchy lives in a **tag registry**; the profile says where it is and whether
  other tools may add to it. Readers MUST accept tags that aren't registered.
- Prefer folders for what a record *is* and tags for what it's *about* across folders.

## 8. Guides: `AGENTS.md`

Guides are written for a reader who knows nothing about the vault. They are **stable**: they
change when the structure or format changes, not when data does, so they never cause sync churn.

### 8.1 Root guide (required)

The vault's front door. Keep it under about 300 lines. It covers:

1. what the vault is and whose it is;
2. which specification and profile it follows, with versions;
3. the areas: each top-level folder in one line, and where its own guide is;
4. the record kinds and the common fields (§4.2);
5. how names, links, tags and dates work here;
6. **what to skip**: app folders, encrypted files, archives;
7. **rules for writing** (§10), in short;
8. **how to answer common questions** in this vault, as short recipes. For example, in a company
   vault: *"Who owns an account? Read `sales/accounts/<name>.md`, field `owner`."* *"What did we
   decide about X? Search `*/decisions/` for X; newest first."*

### 8.2 `CLAUDE.md`

Claude Code reads `CLAUDE.md`, not `AGENTS.md`. Add a root `CLAUDE.md` containing only
`@AGENTS.md`, so both tools read the same guide. A folder MAY have the same pointer.

### 8.3 Folder guides

Every area and every collection SHOULD have an `AGENTS.md`. Plain folders that only partition a
collection (`2026/`, `03/`, `a/`) don't need one.

A folder guide starts with front matter that tools can read without parsing prose, then
explains in prose:

```
---
kind: guide
holds: account                  # record kind; "area" for a folder of collections
naming: "<slug>.md"             # or "<YYYY>/<MM>/<stamp>_<slug>.md"
unique: vault                   # names unique in the "folder" (default) or across the "vault"
index: folder                   # how this folder is indexed (§9.2)
---

# Sales accounts

One record per customer account. ...

## Fields
| Field | Required | Meaning |
...

## Example
...

## Writing here
...
```

The prose covers: what belongs here and what doesn't, every field with its meaning, one short
example record, and any rules for writing in this folder.

## 9. Indexes: `_index.md`

An index lets a tool see what a folder holds without opening each file. Indexes are generated
and never edited by hand.

### 9.1 Format

```
---
kind: index
generator: <app>
count: 214
---

The folder is the truth: anything missing here still exists.

## Folders
- [[sales/accounts/_index|accounts]] — one record per customer account (214)
- [[sales/meetings/_index|meetings]] — customer meeting notes, by month (1,380)

## Records
- [[sales/accounts/acme-corp|Acme Corp]] — manufacturing customer since 2021, renewal due 2027-03
- [[sales/accounts/globex|Globex]] — logistics prospect; pilot running through Q1
```

- **Folders** come first, each with the one-line purpose from its guide and a record count.
- **Records** follow, sorted by name (or newest first in a collection filed by date), each as
  `[[path|title]] — summary`. A record with no `summary` is listed with its title alone.
- Wikilinks make the index a browsable page in Obsidian as well.
- `generator` names the app that wrote it. An index carries **no timestamp**, so two computers
  that generate it from the same files write identical bytes and a sync client sees no conflict.

### 9.2 Where indexes go

A folder's guide sets `index`:

| Value | Meaning |
|---|---|
| `folder` | this folder gets an `_index.md` listing its subfolders and records (the default) |
| `rollup` | one `_index.md` here covers the records of all its partition folders (for example a year index covering its 12 month folders) |
| `none` | no index; file names say enough (for example month folders of dated records) |

- The root and every area SHOULD have an index, so a tool can walk the tree: root → area →
  collection → record.
- **Keep each index under about 300 lines.** Past that, partition the folder (§3.1) and index the
  partitions instead. An index too big to read whole has stopped doing its job.
- **Index pages.** When a folder can't be partitioned (its file paths are fixed), its index is
  split into pages instead: `_index-<part>.md`, by the first letter of the title (`_index-a.md`,
  …, `_index-0.md` for anything that doesn't start with a letter), then by two letters for a
  letter still over the limit (`_index-ma.md`). The folder's `_index.md` then lists its pages
  under `## Pages`, each with its record count.

### 9.3 Keeping indexes current

- One app owns indexing; the profile names it. It rebuilds an index after its folder changes.
  It waits for writes to settle, and writes only when the content differs, so a sync client
  isn't kept busy.
- The indexing app removes an index it generated once nothing needs it, and never overwrites an
  `_index.md` it didn't generate.
- An index may lag. **The folder is the truth.** A tool that adds a file doesn't need to update
  the index.
- `AGENTS.md`, `CLAUDE.md`, `_index.md` and `_index-<part>.md`, in any letter case, are guides,
  not records. Any tool that scans folders for records MUST skip them, and no record may take one
  of these names.

## 10. Rules for writing

These rules keep data intact when several tools write the same vault.

1. **Keep unknown fields.** When rewriting front matter, keep every key you don't understand,
   unchanged.
2. **Dates and times are strings.** They are usually written unquoted (`date: 2026-03-04`,
   `at: 05:45`). Under the YAML 1.2 core schema these are strings, but YAML 1.1 parsers (PyYAML,
   for example) turn dates into date objects, which they may write back in a different form or
   shifted by time zone, and read `05:45` as the number 345 (base 60). Readers MUST use a
   YAML 1.2 core parser or treat these values as strings. Writers MAY quote them; quoted and
   unquoted mean the same. A bare year (`2026`) can parse as a number; treat it as text.
3. **Absent equals empty.** A missing key, `null` and an empty list mean the same thing. Writers
   SHOULD leave out empty values.
4. **Don't touch what you don't own.** Keep exactly as they are, byte for byte: encrypted files,
   and any marked block in a body that the profile reserves (a generated section, an encrypted
   passage).
5. **Write atomically.** Write to a temporary file in the same folder whose name starts with a
   dot (`.<name>.<random>.tmp`), then rename it over the target. Watchers ignore dot-files, and a
   sync client never uploads a half-written file.
6. **Read just before you write.** Re-read the file immediately before changing it and apply your
   change to what is on disk, not to a copy read earlier.
7. **Add rather than rewrite.** Add new information to the end of a record, or in the section it
   belongs to. Rewrite existing text only when a person asks. Apps SHOULD keep the earlier version
   in their app folder.
8. **Delete by moving.** Move a deleted file into your app folder's trash rather than removing it.
9. **Check before you create.** Look for an existing record on the same subject first (by name,
   title and `summary`) and add to it rather than making a duplicate.
10. **Generated files are disposable.** Never edit an `_index.md`.

## 11. Profiles

A profile inherits this specification and defines a kind of vault. It:

- names its areas and collections, or says how the owner chooses them;
- lists its record kinds, each with its folder, file naming and fields;
- says whether names are unique per folder or across the vault;
- says where indexes go (§9.2) and which app keeps them;
- names its app folder and where the tag registry, history and trash live;
- MAY reserve markup in bodies that other tools must keep intact;
- MAY tighten any SHOULD into a MUST.

A profile MUST NOT change the meaning of anything defined here. It SHOULD say which version of
this specification it inherits. A vault names its specification and profile in its root
`AGENTS.md`, and the collections' guides carry the profile's definitions into the vault itself,
so a tool reading the folder never needs the profile document.
