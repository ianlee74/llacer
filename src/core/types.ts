import type { Precision } from "./time.ts";
import type { Coords } from "./util.ts";

export interface Source {
  type: "file" | "email" | "calendar" | "drive" | "url" | "photo" | "git" | string;
  ref: string;
  title?: string;
}

/** A dated fact mentioned inside an entry ("grandma was born 1941-03-08"). */
export interface EntryEvent {
  id: string; // e1, e2 ... unique within the entry
  date: string;
  precision?: Precision;
  date_range?: [string, string];
  estimated?: boolean;
  time_of_day?: string;
  kind?: string; // birth | death | incident | move | milestone | ...
  people?: string[];
  place?: string;
  summary: string;
  source?: { said_by?: string; ref?: string };
  confidence?: "high" | "medium" | "low";
}

/**
 * One thing the entry says happened, at the time it happened: the entry picked apart, so a day can
 * show what happened on it whenever it was written ("last night we had brats" in the next day's
 * entry is a moment the night before). Unlike events, these cover the everyday too.
 */
export interface EntryMoment {
  /** When: a local ISO timestamp, or a date (YYYY-MM-DD) when the text gives no time. */
  at: string;
  /** The time is a guess ("about 8", or worked out from "then I worked for about an hour"). */
  approx?: boolean;
  /** When it ended, if the text says. */
  end?: string;
  /** For a date with no time: morning | afternoon | evening | night. */
  time_of_day?: string;
  /** A short line in the user's voice, past tense ("Had two brats on potato buns for dinner"). */
  summary: string;
  people?: string[];
  place?: string;
}

/** A reference to a place, optionally via a time-bound role ("home"). */
export interface PlaceRef {
  place?: string; // place topic slug
  as?: string; // role or name used in the text
  address?: string; // raw, until resolved to a place topic
  city?: string;
  coords?: Coords;
  how?: "device" | "stated" | "default" | "assumed" | "photo";
}

export interface Stop extends PlaceRef {
  from?: string;
  to?: string;
  arrived?: string;
  activity?: string;
  estimated?: boolean;
}

export interface EntryMeta {
  id: string;
  kind: "journal";
  private?: boolean;
  created: string;
  occurred: string;
  occurred_precision?: Precision;
  end?: string;
  updated: string;
  title: string;
  type?: string;
  /** The project (a projects topic) a work entry belongs to. */
  project?: string;
  /** When the text was last rewritten (editEntry); earlier versions are in .llacer/history. */
  edited?: string;
  /** When text was last added to the end (appendToEntry). */
  appended?: string;
  /**
   * The `- [ ]` items already turned into to-dos (normalised text, see captureEntry in work.ts), so
   * an item whose to-do was done, dismissed or deleted isn't added again. Public entries only.
   */
  captured?: string[];
  tags: string[];
  topics: string[];
  people?: string[];
  written_at?: PlaceRef;
  itinerary?: Stop[];
  events?: EntryEvent[];
  /** The entry picked apart into what happened when; [] when it's been done and found nothing. */
  moments?: EntryMoment[];
  sources?: Source[];
  importance?: number;
  mood?: number;
  energy?: number;
  author?: "me" | "agent";
  confidence?: "high" | "medium" | "low";
  /** How sure research is, 0-100 (review-line.ts); `confidence` is the word that goes with it. */
  confidence_pct?: number;
  review?: "pending" | "approved";
  /** While it waits for the user: the one thing research asks about it. */
  review_question?: string;
  /** It waits whatever its confidence: private or sensitive. */
  review_held?: true;
  research_run?: string;
  follow_ups?: string[];
  /** What llacer would like to ask or suggest about the entry (new people or places, questions); cleared once talked through. */
  flags?: string[];
  /** What was eaten or drunk (foods in the food library; see src/core/health.ts). */
  intake?: IntakeItem[];
  /** Exercise. */
  activity?: ActivityItem[];
  /** A weigh-in. */
  weight?: WeightRecord;
  /** Photos of what was eaten, kept in the vault's media/ folder (src/core/photos.ts). */
  photos?: EntryPhoto[];
  [key: string]: any;
}

export const MEALS = ["breakfast", "lunch", "dinner", "snack", "drink"] as const;
export type Meal = (typeof MEALS)[number];

/** `qty` `unit` (default: servings) of a food: `food` is its slug, `slug@N` for a recipe's version N. */
export interface IntakeItem {
  food: string;
  qty: number;
  unit?: string;
  meal?: Meal;
  /** When it was eaten, when not the entry's occurred time ("last night's dinner" in a morning entry). */
  at?: string;
  /** The amount is a guess ("about 6 oz"). */
  estimated?: boolean;
}

/** A kept photo of a meal: its vault path (media/…), and which meal it shows. */
export interface EntryPhoto {
  path: string;
  meal?: Meal;
  caption?: string;
}

export interface ActivityItem {
  name: string;
  minutes?: number;
  kcal?: number;
  /** met: from MET × weight × time; device: a watch or machine said; user: the user said. */
  kcal_basis?: "met" | "device" | "user";
  met?: number;
  at?: string;
}

export interface WeightRecord {
  kg: number;
  /** As typed ("182.4 lb"). */
  entered?: string;
  at?: string;
}

export interface Entry {
  meta: EntryMeta;
  body: string;
  path: string; // vault-relative, posix
}

export interface Role {
  name: string;
  aliases?: string[];
  from?: string;
  to?: string;
  from_precision?: Precision;
  to_precision?: Precision;
  multi?: boolean;
}

export interface Address {
  street?: string;
  city?: string;
  state?: string;
  postal?: string;
  country?: string;
}

export interface TopicMeta {
  id: string;
  kind: "topic";
  type: string; // people | places | projects | orgs | ideas | pets | hobbies | media | ...
  slug: string;
  title: string;
  aliases?: string[];
  roles?: Role[];
  tags?: string[];
  created: string;
  updated: string;
  // places
  place_kind?: string;
  address?: Address;
  coords?: Coords;
  precision?: string;
  people?: string[];
  [key: string]: any;
}

export interface Topic {
  meta: TopicMeta;
  body: string;
  path: string;
}

export interface TagDef {
  name: string;
  parents?: string[];
  aliases?: string[];
  kind?: "category" | "event";
  start?: string;
  end?: string;
  topic?: string;
}

export interface VaultConfig {
  version: number;
  default_location_role: string;
  recipient?: string; // age public key for private entries
  unlock_ttl_minutes: number;
  idle_threshold_seconds: number;
  [key: string]: any;
}

/** Topic types that are contact records: one record per person, organization or pet. */
export const CONTACT_TYPES = ["people", "orgs", "pets"];

/** A value with its address-book label ("home", "work", "mobile"...). */
export interface Labeled {
  value: string;
  label?: string;
}

/** A postal address on a contact record. */
export interface PostalAddress {
  label?: string;
  po_box?: string;
  extended?: string;
  street?: string;
  city?: string;
  region?: string;
  postal?: string;
  country?: string;
}

/** An ID number kept in a contact's encrypted sidecar (SSN, passport, license, KTN...). */
export interface ContactId {
  kind: string;
  value: string;
  issued?: string;
  expires?: string;
  note?: string;
}

/** A contact's encrypted sidecar: the only private part of a contact record. */
export interface ContactPrivate {
  topic: string; // slug of the contact record
  ids: ContactId[];
  notes: string; // markdown
  /** Hashes of Google Contacts note lines already merged, so a re-import never re-adds them. */
  imported_note_lines: string[];
  updated: string;
}

/** A change to a sidecar, applied directly when unlocked or queued encrypted while locked. */
export interface ContactPrivatePatch {
  topic: string;
  /** Appended to the private notes. */
  notes?: string;
  /** Replaces the private notes (unlocked only). */
  replace_notes?: string;
  /** Added, or updated when kind + value already exist. */
  ids?: ContactId[];
  /** ID values to remove. */
  remove_ids?: string[];
  /** The Google Contacts note: only lines not merged before are appended. */
  google_note?: string;
  google_note_label?: string;
}

export const TOPIC_TYPES =["people", "places", "projects", "orgs", "ideas", "pets", "hobbies", "media", "events"];
