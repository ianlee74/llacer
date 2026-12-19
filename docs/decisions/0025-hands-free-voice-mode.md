# 0025: Hands-free voice mode (#25)

**Built.** Voice mode now runs a whole session without the screen:
- **Silence confirms a save.** A journal read-back ends "Saving it in a few seconds." plus a hidden `<!-- llacer:confirm-save -->` marker (never spoken or shown). After it is spoken in full, a 3 s countdown ("Saving in 3 s · say no to change", draining orb ring) sends `save`. The user's words or an answer word (no, yes, wait, …) cancel it and go to Claude; speech start pauses it; tap, mute or hang-up cancel it.
- **1.2 s end of turn.** On the user's turn the recognizer runs continuously and the turn ends 1.2 s after the last result. llacer's-turn barge-in watch stays non-continuous; a cut-in waits 1.2 s in case the user carries on.
- **Private read-aloud guard.** The server emits `private_read` when a tool result holds decrypted private data or a private history is resumed while unlocked. The client speaks nothing after that point (and guards later replies in the conversation), says "Part of this is private, so it's on screen." and turns captions on. Allowed by a persisted "Private: on screen / read aloud" pill (also obeyed in Converse) or by saying "read it aloud" for the rest of the call.

**Decisions and why.**
- Privacy is decided by where data came from (server-side tool results), not by model-tagged prose; the prompt no longer withholds private details, it only asks for the public part first. The prompt alone was the gap the issue named.
- The marker phrase avoids answer words so its own speaker echo can't cancel the countdown; answer words cancel even in the echo tail, since `fromUser` alone would drop a bare "no".
- Detection is broader than the spec's three signals: search hits of kind private/contact, hits on entries with private parts, and any item whose id is a private entry, because real unlocked results carried private data without a `private: true` flag.
- Replies whose draft edit is rewritten as a whole draft are withheld entirely (`privateAt` 0), since the cut point moves.
- After the echo window, any words cancel the countdown; a speech-start pause with no words resumes after 1.5 s so a cough can't hold it forever.
- `jobs.ts` keeps only the first `private_read` per turn.

**Turned down.**
- Headphone detection / speaker-only tap-to-interrupt: browsers can't detect headphones reliably, and existing echo filtering covers both.
- Recognising yes/no in the client: Claude already handles them. Auto-save outside voice mode, finer private spans in prose, and a settings screen: out of scope.
- Continuous recognition during llacer's turn: its echo would pile up and trip `fromUser`.

**Open.** The manual spoken-session run (Chrome, Android, speaker and headphones) was not done.
