'use strict';
// Does a reply trigger's "contains" phrase actually occur in a reply?
// Word-boundary matching, not raw substring: "UNBLOCKED" must not fire a
// BLOCKED trigger, and "BEFORE REVIEW" must not fire FOR REVIEW. A match
// immediately preceded by "not" is a negation ("not FOR REVIEW yet"), not
// a call, and does not count. Case-insensitive. Matching runs over the
// whole reply text, quotes included — flow replies never reach the trigger
// check at all (the caller skips replies that are part of a run).
function replyMatches(reply, contains) {
  const phrase = String(contains ?? '').trim();
  if (!phrase) return true;
  const text = String(reply ?? '');
  const esc = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(`(?<![A-Za-z0-9])${esc}(?![A-Za-z0-9])`, 'gi');
  let m;
  while ((m = re.exec(text)) !== null) {
    if (/\bnot\s+$/i.test(text.slice(0, m.index))) continue;
    return true;
  }
  return false;
}

// The most recent time a routine ("every <days> at HH:MM"; no days = every day)
// was due at or before nowMs, or null if it wasn't due in the past week or the
// time is unreadable. Used at launch to spot routines that fell due while the
// app was closed: an occurrence after the previous launch that never ran.
function lastScheduledOccurrence(trigger, nowMs) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(trigger?.time ?? ''));
  if (!m) return null;
  const days = Array.isArray(trigger.days) && trigger.days.length ? trigger.days : null;
  const d = new Date(nowMs);
  for (let back = 0; back < 8; back++) {
    const cand = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back, Number(m[1]), Number(m[2]), 0, 0);
    if (cand.getTime() > nowMs) continue;
    if (days && !days.includes(cand.getDay())) continue;
    return cand.getTime();
  }
  return null;
}
module.exports = { replyMatches, lastScheduledOccurrence };
