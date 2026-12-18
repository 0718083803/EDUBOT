/**
 * Puts a tester's answer in EDUBOT's own words WITHOUT changing its meaning. Rule-based (no AI):
 *  1. tidy: texting shorthand spelled out (u → you, pls → please, coz → because…), "i" → "I",
 *     capital letters for days and months,
 *     spaces after initials ("T.Chiwetu" → "T. Chiwetu"), capital letters, a full stop;
 *  2. short replies become a full sentence built from the question, e.g.
 *     "Who is the principal?" + "it's Mr Moyo" → "The principal is Mr Moyo."
 *     "Do you have a football team?" + "yes" → "Yes, we have a football team."
 * Only these safe patterns are used; anything else is just tidied. The school always sees both
 * versions and chooses (or types its own) before anything is published.
 */

const SHORTHAND: Record<string, string> = {
  u: 'you', ur: 'your', r: 'are', pls: 'please', plz: 'please', coz: 'because', cos: 'because', bcoz: 'because',
  bcz: 'because', thru: 'through', tho: 'though', n: 'and', wk: 'week', wknd: 'weekend', yr: 'year',
  yrs: 'years', govt: 'government', info: 'information', abt: 'about', b4: 'before', '2day': 'today', tmrw: 'tomorrow',
  msg: 'message', ok: 'OK', yep: 'yes', yeah: 'yes', ya: 'yes', yah: 'yes', nope: 'no', nah: 'no',
};

const lowerFirst = (s: string) => (/^[A-Z][a-z]/.test(s) ? s.charAt(0).toLowerCase() + s.slice(1) : s);
const upperFirst = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

export function tidy(text: string): string {
  let s = text.replace(/\s+/g, ' ').trim();
  s = s.replace(/(^|[\s(])([\w&]+)(?=$|[\s.,!?;:)])/g, (m, pre: string, word: string) => {
    const full = SHORTHAND[word.toLowerCase()];
    return full ? pre + full : m;
  });
  s = s.replace(/\bi\b/g, 'I').replace(/\bim\b/gi, "I'm").replace(/\bdont\b/gi, "don't").replace(/\bits\s(?=a|an|the|at|in|on|for|mr|mrs|ms|dr)\b/gi, "it's ");
  s = s.replace(/\b([A-Z])\.(?=[A-Z][a-z])/g, '$1. '); // T.Chiwetu → T. Chiwetu
  s = s.replace(/\b(monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|june|july|august|september|october|november|december)\b/gi, (d: string) => upperFirst(d.toLowerCase()));
  s = s.replace(/\s+([,.!?;:])/g, '$1').replace(/(?<!\d)([,;:])(?=\S)|([,;:])(?=[^\s\d])/g, (m) => `${m} `); // never inside 7:15 or 1,000
  s = s.replace(/(^|[.!?]\s+)([a-z])/g, (_m, pre: string, ch: string) => pre + ch.toUpperCase());
  if (s && !/[.!?)]$/.test(s)) s += '.';
  return s;
}

const subject = (thing: string) => {
  const t = thing.trim();
  return /^(the|a|an|our|your|my|this|that)\b/i.test(t) || /^[A-Z]/.test(t) ? t : `the ${t}`;
};
/** "your fees" → "our fees" (EDUBOT speaks for the school). */
const ourWords = (s: string) => s.replace(/\byour\b/gi, 'our').replace(/\byou\b/gi, 'we');

/** The answer in EDUBOT's words; returns the tidied answer when no safe pattern applies. */
export function rewordAnswer(question: string, answer: string): string {
  const q = question.replace(/\s+/g, ' ').trim().replace(/[?.!\s]+$/, '');
  const a = tidy(answer);
  const bare = a.replace(/[.!]+$/, '');

  // Who/what/where is X? + "(it's|it is|he is|she is|that's)? Y"
  const whoWhat = /^(who|what|where)(?:'s| is| are)\s+(.+)$/i.exec(q);
  if (whoWhat) {
    const [, kind, thing] = whoWhat as unknown as [string, string, string];
    const rest = bare.replace(/^(it's|it is|its|he is|he's|she is|she's|that's|that is|they are|they're)\s+/i, '');
    // One short sentence (a full stop after an initial such as "T. Chiwetu" doesn't count).
    const isShort = rest.split(/\s+/).length <= 12 && !/[a-z]{2}[.!?]\s/i.test(rest);
    if (isShort && rest !== bare || (isShort && kind.toLowerCase() === 'who')) {
      const verb = /^(who|what|where) are$/i.test(q.split(/\s+/).slice(0, 2).join(' ')) ? 'are' : 'is';
      const loc = kind.toLowerCase() === 'where' && !/^(at|in|on|near|behind|opposite|next)\b/i.test(rest) ? 'at ' : '';
      return `${upperFirst(ourWords(subject(lowerFirst(thing))))} ${verb} ${loc}${rest}.`;
    }
  }

  // Yes/no questions answered with just "yes" / "no" (optionally followed by more words).
  const yesNo = /^(yes|no)\b[,.!\s]*(.*)$/i.exec(bare);
  if (yesNo) {
    const [, word, more] = yesNo as unknown as [string, string, string];
    const yes = word.toLowerCase() === 'yes';
    const doYou = /^do you (have|offer|provide|accept|teach|allow|sell|run)\s+(.+)$/i.exec(q);
    const isThere = /^(?:is|are) there\s+(.+)$/i.exec(q);
    const doesSchool = /^does (?:the|your) school (have|offer|provide|accept|teach|allow|sell|run)\s+(.+)$/i.exec(q);
    let sentence = '';
    if (doYou) sentence = yes ? `we ${doYou[1]!.toLowerCase()} ${ourWords(doYou[2]!)}` : `we don't ${doYou[1]!.toLowerCase()} ${ourWords(doYou[2]!)}`;
    else if (doesSchool) {
      const v = doesSchool[1]!.toLowerCase();
      const third = v === 'teach' ? 'teaches' : v === 'have' ? 'has' : `${v}s`;
      sentence = yes ? `the school ${third} ${doesSchool[2]}` : `the school doesn't ${v} ${doesSchool[2]}`;
    } else if (isThere) {
      const plural = /^are/i.test(q);
      sentence = yes ? `there ${plural ? 'are' : 'is'} ${isThere[1]}` : `there ${plural ? "aren't" : "isn't"} ${isThere[1]}`;
    }
    // Rebuild only a bare yes/no, or one followed by a short detail ("yes, every Friday").
    // A full answer after "yes" ("Yes, there is a boys team that…") is only tidied.
    const detail = !more || /^(at|on|in|every|from|for|during|near|after|before|only|twice|once|daily|weekly|but)\b/i.test(more);
    if (sentence && detail) return `${yes ? 'Yes' : 'No'}, ${sentence}${more ? `, ${lowerFirst(tidy(more))}` : '.'}`;
  }
  return a;
}
