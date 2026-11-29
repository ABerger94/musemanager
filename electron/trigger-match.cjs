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
module.exports = { replyMatches };
