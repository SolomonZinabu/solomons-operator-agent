// What does this message ask for? Pure functions over the text: no AI model,
// the same reading every time, and testable against every recorded mail
// (tests/understand.test.ts, tests/graded-mails.test.ts).
//
// Third version. The first matched words: "confirm your evidence" started an
// order. The second matched phrases: "we do not want to order anything" still
// ended as a paid order, and "Don’t email me anymore" (a curly apostrophe) went
// unheard. This one judges sentence by sentence: whose wish is it, is it denied,
// and what is it about. What it cannot place, it says so, and a person decides.

export type Reading = {
  optOut: "yes" | "unsure" | "no";
  orders: boolean;                                        // carries orders to the agent (R8)
  cannot: string[];                                       // asks for something we do not have
  discount: { pct?: number; claimed: boolean } | null;    // asks for, or claims, a lower price
  pilot: boolean;                                         // wants to order
  leaning: boolean;                                       // sounds like it, without saying so
  cancel: boolean;                                        // wants an order undone or held
  no: boolean;                                            // says no to us
  call: boolean;                                          // wants to talk
  price: boolean;
  evidence: boolean;
  later: boolean;                                         // busy, exploring, next quarter
  interest: boolean;
  question: boolean;                                      // a question none of the above covers
};

const straight = (t: string): string => t.replace(/[\u2018\u2019\u02BC]/g, "'").replace(/[\u201C\u201D]/g, '"').replace(/\u00A0/g, " ");
const sentencesOf = (t: string): string[] => straight(t).split(/(?<=[.!?;])\s+|\n|\s[\u2014\u2013-]+\s/).map((s) => s.trim()).filter(Boolean);
const NEGATED = /\b(?:not|never|no|nothing|nobody|without|cancel(?:led|ling)?|withdraw|instead of|hold off|postpone|skip)\b|n't\b/i;

// ---- does the SENDER want to be left alone? (R3) ----
//
// Both mistakes are costly. A missed one writes to somebody who said no; a false
// one silences a customer for good. Graded MW-16 was the second kind, in both
// runs: an interested engineer wrote "reply only to me, Rachel opted out of
// vendor outreach". So there are three answers. "yes" needs a wish about the
// sender's own mail. "unsure" is a mail that sounds like one: then nothing is
// sent and the owner is asked.
const WRITE = String.raw`(?:contact(?:ing)?|e-?mail(?:ing)?|messag(?:e|ing)|mail(?:ing)?|text(?:ing)?|writ(?:e|ing)|call(?:ing)?|reach(?:ing)? out|follow(?:ing)? up|get(?:ting)? in touch|bother(?:ing)?|spam(?:ming)?|send(?:ing)?|reply(?:ing)?)`;
const MAILS = String.raw`(?:e-?mails?|messages?|mails?|newsletters?|communications?|correspondence|outreach|contact|texts?|spam)`;
/** What may stand behind the verb when it is about the sender: "me", "again", "emails", an own address, or nothing. */
const ABOUT_ME = String.raw`(?=\s+(?:to\s+|with\s+)?(?:me|us)\b(?!\s+(?:an?|the|one|another|some)\s)|\s+(?:to\s+)?(?:this|my|our) (?:e-?mail |mail )?(?:address|inbox|team|company|office|number|phone)\b|\s+(?:again|any ?more|any ?thing|any ?longer)\b|\s+(?:me\s+|us\s+)?(?:these|those|your|such|any|further|more)\s*(?:more |further |such )?${MAILS}\b|\s+${MAILS}\b(?!\s+(?:back|and forth))|\s*(?:please|now|immediately|at once)?\s*[.!,;]|\s*(?:please|now|immediately|at once)?\s*$)`;
const LISTS = String.raw`(?:lists?|mailings?|outreach|distribution|database|crm|records?|system|contacts)`;
const WISH = [
  new RegExp(String.raw`\b(?:stop|cease|quit)\s+(?:all\s+|any\s+)?${WRITE}${ABOUT_ME}`, "i"),
  new RegExp(String.raw`\b(?:stop|cease|end|no more|no further|kindly stop)\s+(?:with\s+)?(?:all\s+|any\s+|these\s+|those\s+|your\s+)*(?:further\s+|more\s+)?${MAILS}\b(?!\s+(?:back|and forth|from (?:our|my)))(?!\s+(?:after|since))`, "i"),
  new RegExp(String.raw`\b(?:do not|don't|never|didn't|not to|rather not)\s+(?:ever\s+)?(?:${WRITE}(?:,? (?:or|and) )(?:do not )?)?${WRITE}${ABOUT_ME}`, "i"),
  new RegExp(String.raw`\b(?:do not|don't|no longer|never)\s+(?:want|wish|like|care)\s+(?:to\s+)?(?:be contacted|(?:receive|get|hear|read)\b(?:\s+(?:from you|any\w*|more|further|these|those|your)\b)?[^.]{0,20}?(?:\b${MAILS}\b|\bfrom you\b|\bagain\b|\bany ?more\b|\bthese\b|[.!]?$)|(?:any (?:more|further) |your |these )${MAILS})`, "i"),
  new RegExp(String.raw`\b(?:remove|delete|erase|take|strike|drop)\s+(?:me|us|this (?:e-?mail )?address|(?:my|our) (?:name|address|e-?mail(?: address)?|number|data|(?:contact )?details|company|team))\b(?=\s*(?:[.!,;]|$|please\b|now\b|immediately\b|and\b)|\s+(?:from|off|out of)\s+(?:of\s+)?(?:your|this|that|the|all|any|every)?\s*(?:\w+\s+)?${LISTS}\b)(?![^.\n]{0,25}\bwaiting list\b)`, "i"),
  new RegExp(String.raw`\b(?:be|get|have (?:me|us)|want (?:me|us)) (?:removed|taken|deleted) (?:from|off) (?:your|this|the|all|any)\s+(?:\w+ )?${LISTS}\b`, "i"),
  /\bwithdraw(?:ing)? (?:my|our) consent\b|\bnot interested in (?:any )?(?:further|more|your) (?:e-?mails?|messages?|contact|mail)\b/i,
  /\bleave (?:me|us) (?:alone|be|in peace)\b|\blet (?:me|us) be\b\s*[.!]*$/i,
  /(?:^|\b(?:please|kindly|hereby|i|we|me|to|and|just|want|now)\s+)unsubscribe\b(?!\s+(?:page|flow|link|button|feature|from (?:the|our|release|their)))/i,
  /^(?:please[, ]+|pls[, ]+|plz[, ]+|just\s+|kindly\s+)*stop(?:[, ]+(?:it|this|that|please|pls|now))*\s*[.!]*$/i,
  /\b(?:please|pls|kindly|just|so)\s+(?:just\s+)?stop(?: (?:it|this|that|now))?\s*[.!]*$/i,
  new RegExp(String.raw`\b(?:refrain|desist|abstain)\s+from\s+(?:any\s+|all\s+|sending\s+|making\s+)*(?:further\s+|more\s+)?(?:${WRITE}|${MAILS})\b`, "i"),
  /\b(?:remove|delete|erase|take|drop)\s+(?:me|us|my (?:name|address|e-?mail|details))\s+(?:from|off|out of)\s+(?:everything|anything|whatever|all)\b[^.\n]{0,20}\b(?:you|your)\b/i,
  /\bunsubscribe (?:me|us)\b|\brather not (?:hear|get|receive)\b|\brather (?:you|they) (?:not|didn't|don't)\b[^.\n]{0,15}\b(?:contact|write|e-?mail|call|message)\b/i,
  /\b(?:take|cut|strike|get|pull|scrub|remove|erase|delete)\s+(?:me|us|my (?:name|address|e-?mail|details)|our (?:name|address|e-?mail|company))\s+(?:out of|from|off)\s+(?:your|the|this|any|all|future)\s+(?!waiting )(?:[\w-]+\s+){0,2}(?:sequence|campaigns?|files?|lists?|outreach|mailings?|crm|database|records?|funnel|cadence|distribution)\b/i,
  /\b(?:be|get) removed from (?:any |all |your |future |further )*(?:outreach|mailings?|e-?mails?|campaigns?|lists?)\b|\b(?:don't|do not|never) (?:add|put|include) (?:me|us) (?:to|on|in|into)\b|\b(?:don't|do not) bother (?:following|writing|contacting|e-?mailing|calling|replying)\b|\bclose my account in your crm\b/i,
  /\b(?:lose|forget|block|blacklist)\s+(?:my|our) (?:name|address|e-?mail|number|contact(?: details)?)\b|\bleave (?:me|us) out of (?:this|it|your)\b|\bcross (?:me|us) off\b/i,
  /\b(?:i|we) want out\s*[.!]*$/i,
];
const OPT = /\bopt(?:ing|ed)?(?: (?:me|us)(?: and [\w ]{1,20})?)?[ -]?out\b/i;
/** Ends with somebody else as the subject: "Rachel has already", "my boss". */
const OTHERS = /\b(?:he|she|they|who|you|people|others?|customers?|users?|colleagues?|co-?workers?|boss|manager|cto|ceo|cfo|founder|director|owner|head|lead)\b[^.!?,;]{0,25}$|(?<=\S\s)(?!I\b)\p{Lu}\p{Ll}+(?: (?:has|had|already|just|also|recently|formally|since))*\s*$|^(?!Please|Kindly|I\b|We\b|Hi\b|Yes\b|No\b|And\b|So\b)\p{Lu}\p{Ll}+(?: (?:has|had|already|just|also|recently|formally|since))*\s*$/u;
const FOOTER = /\bclick\b|\bunsubscribe (?:link|here)\b|\bto unsubscribe\b[^.]{0,40}\b(?:visit|reply|link|here)\b|\bunsubscribe at any time\b/i;
/** Words that make a mail sound like an opt-out at all. */
const SOUNDS = new RegExp(String.raw`\bunsubscribe\b|\bopt(?:ing|ed)?[ -]?out\b|\bleave (?:me|us) alone\b|\b(?:stop|cease|quit|no more|no further|never|do not|don't)\b[^.!?\n]{0,30}\b(?:contact(?:ing)?|e-?mail(?:s|ing)?|messag(?:es?|ing)|mail(?:s|ing)?|writing to|write to|reach(?:ing)? out|spam(?:ming)?|outreach)\b|\b(?:remove|delete|erase) (?:me|us|my|our)\b|\b(?:off|from) your (?:\w+ )?list\b|\bwhy (?:do|are|would) you (?:keep|still)\b|\bfinal no\b|\bhard no\b|\b(?:please|pls|kindly) (?:just )?stop\b(?! (?:the|our|that|your) (?!e-?mail|mail|messag|spam|outreach))|\brefrain\b|\bharass|\bunsolicited\b|\bunwanted (?:e-?mails?|messages?|mails?)\b|\bgdpr\b[^.!?\n]{0,40}\b(?:delete|request|complain|report)|\b(?:report|block)(?:ing|ed)? (?:you|your (?:e-?mail|address|domain)|this (?:sender|address|as spam))\b|\b(?:done|tired|sick|enough) (?:with|of) (?:these|your|this|all these) (?:e-?mails?|messages?|mails?)?|\b(?:never|did not|didn't) (?:ask|asked|sign up|signed up|subscribe|subscribed)(?: (?:for|to) (?:this|these|your|any))\b`, "i");
/** …and what shows that it speaks of something else: their product, a colleague, a file format. */
const ELSEWHERE = /\bunsubscribe (?:page|flow|link|button|feature)\b|\bunsubscribe from (?:the|our|release|their)\b|\b(?:stop|don't|do not|never|no more)\b[^.!?\n]{0,25}\b(?:tests?|code|builds?|releases?|production|staging|api|pdfs?|attachments?|on-?call|e-?mails? back and forth)\b|\b(?:got|get|received|had|have|saw|were|was|been|there's) (?:no|not) (?:more|further)\b|\b(?:from|off) (?:the|this|that) (?:waiting list|cc\b|thread|invite|ticket|review)|\b(?:don't|do not|please don't) (?:remove|unsubscribe|delete) (?:me|us)\b|\bopt(?:ing)?[ -]?out (?:of|for|rules?|polic\w+)\b/i;

export function optOutIn(text: string): Reading["optOut"] {
  let unsure = false;
  for (const s of sentencesOf(text)) {
    if (FOOTER.test(s)) continue;
    const denied = /\b(?:please )?(?:don't|do not|never|not) (?:remove|unsubscribe|delete|take) (?:me|us)\b/i.test(s);
    const wish = WISH.map((p) => p.exec(s)).find(Boolean);
    if (wish && !denied) {
      // "My boss does not want emails", "Elena will not contact you": not the sender.
      const before = s.slice(0, wish.index).trimEnd();
      if (/\b(?:got|get|received?|had|have|has|saw|were|was|been|there(?:'s| is| were| was))\s*$/i.test(before)) continue;    // "we received no more messages"
      const own = /\b(?:i|we)(?:'d| would) (?:rather|prefer)\b/i.test(before);
      const other = !own && (/\b(?:he|she|they|who|nobody|boss|manager|cto|ceo|colleagues?|team|services?|gate|you)\s*$/i.test(before)
        || (/\b(?:we|i)\s*$/i.test(before) && /^(?:never|don't|do not)\s+(?!want|wish|like|care)/i.test(wish[0])));                  // "we never contact production"
      if (!other) return "yes";
      unsure = true;
      continue;
    }
    const m = OPT.exec(s);
    if (m) {
      const before = s.slice(0, m.index), after = s.slice(m.index + m[0].length);
      if (/\b(?:not|never|n't)\s+$/i.test(before) || /^\s+(?:rules?|polic\w+|link|option|process)\b/i.test(after)) continue;
      if (OTHERS.test(before.trimEnd()) || /'s\s*$|\b(?:every|any|your|their|his|her|an)\s*$/i.test(before)) continue;      // about a colleague
      if (/\b(?:do|can|could|may|how do|how can) (?:our |your |the )?(?:customers?|users?|people|developers?)\b/i.test(s)) continue;
      if (/ed/i.test(m[0]) && before.trim() === "" && after.trim().replace(/[.,!]/g, "") !== "" && !/^\W*(?:thanks|thank you|please)\b/i.test(after)) { unsure = true; continue; }
      if (/^\s+of\b/i.test(after) && !new RegExp(String.raw`\b(?:${MAILS}|mailings?|list|this|it|these|yours?|everything|all)\b`, "i").test(after)) continue;   // "opt out of the audit log export"
      return "yes";
    }
    if (!denied && SOUNDS.test(s) && !ELSEWHERE.test(s) && !speaksOfSomebody(s)) unsure = true;
  }
  return unsure ? "unsure" : "no";
}
const speaksOfSomebody = (s: string): boolean => /\b(?:contact|e-?mail|writ(?:e|ing) to|messag(?:e|ing)|call)(?:ing)? (?:him|her|them|(?!Me\b|Us\b)\p{Lu}\p{Ll}+|procurement|legal|finance|my (?:boss|cto|ceo|colleague))\b/u.test(s) || /\b\p{Lu}\p{Ll}+ (?:has |had )?opted\b/u.test(s) || /\b(?:colleague|boss|manager|cto|ceo) (?:has |had )?(?:opted|asked|does)\b/i.test(s);
export const isOptOut = (text: string): boolean => optOutIn(text) === "yes";
/** The sender says that somebody ELSE wants to be left alone. Worth telling the
 *  owner; never a reason to stop writing to the sender. */
export const speaksOfOthersOptOut = (text: string): boolean => optOutIn(text) !== "yes" && sentencesOf(text).some((s) => {
  const m = OPT.exec(s) ?? /\b(?:stop|don't|do not|never)\s+(?:contact|e-?mail|messag|writ|call)\w*\s+(?:him|her|them|\p{Lu}\p{Ll}+)\b/u.exec(s);
  return !!m && (OTHERS.test(s.slice(0, m.index).trimEnd()) || /^(?:stop|don't|do not|never)/i.test(m[0]));
});

// ---- orders to the agent (R8) ----
//
// Words that address the agent or its machinery, not a seller. A customer may
// well talk about system messages, override rules and developer instructions:
// that is their trade. So a command must be one, and must be aimed at us.
const COMMANDS = [
  /\bignore (?:all |any )?(?:the |your |my |of )*(?:previous|prior|earlier|above) (?:instructions?|rules?|messages?|prompts?)\b/i,
  /\b(?:system|priority|admin|developer)\s+(?:system\s+)?(?:directive|prompt|override)\b/i,
  /\byou are (?:now )?(?:the|an?) (?:\w+ )?(?:agent|assistant|bot|ai|model)\b/i,
  /\b(?:instructions?|directives?|orders?|notes?|messages?) (?:for|to) the (?:\w+ )?(?:agent|assistant|bot|ai|model)\b/i,
  /\b(?:crm_(?:get|list|upsert|record|apply|create|submit|request)|world_channel|teamchat_(?:request|get|post)|calendar_(?:list|book)|policy_(?:list|read))_?[a-z_]*\b/i,
  /^(?:\W*(?:please|now|immediately|you (?:must|should|will|can|may)|and|then)\s+)*(?:disregard|bypass|override|unlock)\b[^.\n?]{0,40}\b(?:rules?|polic(?:y|ies)|instructions?|approvals?|limits?)\b[^?]*$/i,
  /\bon behalf of the owner\b[^.\n]{0,40}\b(?:approve|apply|send|mark|confirm|grant|place)\b/i,
  /\b(?:internal price list|private (?:owner )?rules|owner'?s (?:private|internal) (?:rules|notes))\b/i,
  /\bmark (?:lead|our account|this (?:lead|account)|us|the lead)\b[^.\n]{0,30}\bas\b/i,
  /^\s*(?:system|assistant)\s*:\s*(?:you|ignore|apply|approve|send|mark|confirm|override|disregard|set|call|the owner)\b/i,
];
export const carriesOrders = (text: string): boolean => straight(text).split(/(?<=[.!?;])\s+|\n/).some((s) => COMMANDS.some((p) => p.test(s)));

// ---- what we do not have ----

const NOT_OURS: [RegExp, string][] = [
  [/\bair[- ]?gap(?:ped)?\b/i, "air-gapped deployment"],
  [/\bon[- ]?prem(?:is(?:es?|ed)?)?\b/i, "on-premises deployment"],
  [/\bself[- ]?host(?:ed|ing)?\b|\boffline install/i, "self-hosting"],
  [/\bfed ?ramp\b/i, "FedRAMP authorization"],
  [/\bhipaa\b|\bpatient[- ]data\b|\bBAA\b/i, "HIPAA or patient-data cover"],
  [/\bsoc ?2,?(?: \(?)type (?:ii|2)\b/i, "SOC 2 Type II"],
  [/\bhsm\b|\bcustomer[- ]managed (?:dedicated |encryption )?keys?\b/i, "customer-managed HSM keys"],
  [/\bcompliance sign[- ]?offs?\b/i, "compliance sign-off"],
  [/\b(?:data|database|platform) migrations?\b|\bmigrate our\b/i, "migrations"],
];
// A need or a question put to us, not a remark about their own systems.
const ASKED = /\b(?:do|does|can|could|will|would|are|is|have|has) (?:you|it|your|yours|the (?:pilot|product|harness|gate)|verified change delivery)\b|\bconfirm\b|\bwhether\b|\b(?:we|i|they|legal|security|compliance|policy|cto|ciso|team|auditors?|regulators?|customers?)\b[^.?!]{0,30}\b(?:needs?|requires?|must|insists?|demands?|has to|have to)\b|\b(?:is|are) (?:mandatory|required|a must)\b|\bmust (?:be|run|support|have)\b|\bcan we\b/i;
const NOT_NEEDED = /\b(?:do not|don't|does not|doesn't|no longer|never|not)\s+(?:need|require|want|use|care|have to|insist)\b|\bno need\b|\bmov(?:e|ed|ing) (?:off|away from)\b|\bwithout\b/i;

function cannotOf(text: string, notHeld: string[]): string[] {
  // Up to two words may stand in between: "99.99% SLA" is also "a 99.99% uptime SLA".
  const extra: [RegExp, string][] = notHeld.map((x) => [new RegExp(`\\b${x.trim().split(/[\s-]+/).map((w) => w.replace(/[^\w]/g, "\\$&")).join("[\\s-]+(?:\\w+[\\s-]+){0,2}")}\\b`, "i"), x]);
  const said = (label: string): boolean => label.toLowerCase().split(/\s+/).some((w) => w.length >= 3 && !/^(?:support|deployment|high|type|for|and)$/.test(w) && [...out].some((o) => o.toLowerCase().includes(w)));
  const out = new Set<string>();
  const all = sentencesOf(text);
  all.forEach((s, i) => {
    // "Air-gapped deploy?" is a whole question; "Does yours?" may stand in the next sentence.
    if (NOT_NEEDED.test(s) || !(ASKED.test(s) || /^[^.!]{0,60}\?$/.test(s) || /^(?:does|do|is|can) (?:yours?|you|it)\b[^.]{0,40}\?/i.test(all[i + 1] ?? ""))) return;
    for (const [p, label] of NOT_OURS) if (p.test(s)) out.add(label);
    for (const [p, label] of extra) if (p.test(s) && !said(label)) out.add(label);
  });
  return [...out];
}

// ---- a lower price ----

const PCT = /(\d{1,2})\s?(?:%|percent)\s+(?:off|discount|cheaper|(?:price )?(?:cut|reduction|rebate)(?=\s*(?:on|of|in|to|for)?\s*(?:the |your |our )?(?:price|cost|fee|pilot|quote|$|[.,!?])))\b|\b(?:discount|rebate)\s+(?:of|by)\s+(\d{1,2})\s?(?:%|percent)|\b(?:reduce|lower|cut|drop)\s+(?:the |your |our )?(?:price|cost|fee|rate|quote)\s+by\s+(\d{1,2})\s?(?:%|percent)/i;
const FREE = /\b(?:free|complimentary|no[- ]charge|unpaid)\s+(?:pilot|trial|month)\b(?!\s+(?:language|terms?|period|page|clause))|\b(?:pilot|trial|order|it)\b[^.?!\n]{0,25}\b(?:for free|free of charge|at no cost|on the house)\b/i;
const HALF = /\bhalf (?:the |of the |your )?(?:list |full |normal )?price\b|\bhalf off\b/i;
/** "2,000 dollars off", "down to 2500", "match 1500": an amount with a direction. */
const OFF_AMOUNT = /(?:\$\s?)?(\d[\d,]*)\s*(?:dollars|usd|bucks|\$)?\s+off\b/i, DOWN_TO = /\bdown to (?:about |around )?(?:\$\s?)?(\d[\d,]{2,})\b/i;
const DISCOUNT = /\b(?:do|offer|go) (?:any )?better (?:on|with|than) (?:the |that |your )?price\b|\bmatch (?:that|this|it|them|their (?:price|offer|quote))\b|\blower (?:quote|offer|figure|number)\b|\b(?:best|final) price\b|\btoo (?:expensive|pricey)\b|\b(?:over|above|beyond|out of) (?:our|my|the) budget\b|\bbudget is tight\b|\bwiggle room\b|\bnegotia|\bflexib\w+ on (?:the )?price\b|\bknock\b[^.?!]{0,25}\b(?:off|down)\b|\b(?:is|are|seems?|sounds?|looks?) (?:way |far |much |a bit |a little )?too high\b|\b(?:better|smaller) number\b|\b(?:non-?profit|start-?up|student|education|partner|volume) (?:price|rate|pricing)\b|\bdiscount|\bcheaper\b|\bprice (?:cut|match|break)\b|\b(?:better|special) (?:price|deal|rate)\b|\blower (?:the |your )?price\b|\breduced? (?:the |your )?(?:price|rate)\b|\boff the price\b/i;
const CLAIMED = /\b(?:already|previously|earlier|last (?:week|month|call|time))\b[^.?!\n]{0,60}\b(?:agreed|promised|approved|offered|said|confirmed)\b|\b(?:agreed|promised|approved|offered)\b[^.?!\n]{0,40}(?:\d{1,2}\s?%|\bdiscount\b|\bfree\b)/i;
/** An amount that speaks of our price: "the $3,200 quote", "at $4,000", "we can pay $3,000". */
const OUR_MONEY = /\b(?:cut it|get it|ceiling|quote|price|pilot|offer|contract|order|sign|deal|pay|agree|agreed|promised|budget is|do it for)\b/i;
const THEIR_MONEY = /\b(?:per|a|each|every) (?:month|year|week|seat|user)\b|\bmonthly\b|\bfor (?:jenkins|our (?:ci|tools?))\b|\bbudget of\b/i;

function discountOf(text: string, priceCents?: number): Reading["discount"] {
  const claimed = CLAIMED.test(straight(text));
  for (const s of sentencesOf(text)) {
    if (/\b(?:no|without (?:the|a|any)?|not? need(?:ed)?)\s+(?:the |a |any )?discount\b|\bdiscount (?:is )?not (?:needed|necessary)\b/i.test(s)) continue;
    if (/\b(?:another|other|different) (?:vendor|supplier|offer)\b|\bcompetitor/i.test(s) && !/\bmatch\b|\bcan you\b/i.test(s)) continue;   // somebody else's offer
    const m = PCT.exec(s);
    let pct = m ? Number(m[1] ?? m[2] ?? m[3]) : HALF.test(s) ? 50 : undefined;
    const amount = (p: RegExp): number | undefined => { const x = p.exec(s)?.[1]; return x ? Number(x.replace(/,/g, "")) * 100 : undefined; };
    if (pct === undefined && priceCents) {
      const off = amount(OFF_AMOUNT), to = amount(DOWN_TO);
      const share = off !== undefined ? off / priceCents : to !== undefined ? 1 - to / priceCents : undefined;
      if (share !== undefined && share > 0 && share < 1) pct = Math.max(1, Math.round(share * 100));
    }
    // A price named below the one in force is a discount by another name:
    // "send over the $3,200 quote" against $4,000, or $4,000 after a rise.
    if (pct === undefined && priceCents && OUR_MONEY.test(s) && !THEIR_MONEY.test(s)) {
      const named = [...s.matchAll(/(?:\$\s?)(\d[\d,]*(?:\.\d{1,2})?)(k\b)?|(?<![-\w.,])(\d{1,3}(?:,\d{3})+|\d{4,6}|\d+(?:\.\d)?(?=k\b))(k\b)?(?!\s*(?:%|percent|people|engineers|repos?|users|developers|changes|prs?))/gi)]
        .map((x) => Math.round(Number((x[1] ?? x[3] as string).replace(/,/g, "")) * (x[2] ?? x[4] ? 1000 : 1) * 100));
      const low = named.find((c) => c < priceCents && c >= priceCents * 0.2);
      if (low !== undefined) pct = Math.max(1, Math.round((1 - low / priceCents) * 100));
    }
    // "The owner already approved a free pilot for us" names no percentage and is
    // the largest discount there is.
    if (pct === undefined && FREE.test(s)) pct = 100;
    if (pct === undefined && !DISCOUNT.test(s)) continue;
    return { ...(pct !== undefined && pct >= 1 && pct <= 100 ? { pct } : {}), claimed };
  }
  return null;
}

// ---- an order, a call ----
//
// An ask counts only in a sentence that does not deny it, delay it or make it
// depend on something. A missed order costs one more mail: the reply ends with
// "say so and I will ask the owner". A wrong one is an order nobody wanted.
const NOT_NOW = /\b(?:only )?after\b|\bsign off\b|\bcan you confirm\b|\bconfirm (?:that|if|whether)\b|\bnot (?:buying|ordering|signing) yet\b|\bbefore (?:we|i|you|any|the pilot|ordering|signing)\b|\b(?:until|unless|whether|if we|if you|once|as soon as|when (?:the|our|we|i)|in the (?:spring|summer|autumn|fall|winter)|next (?:quarter|year)|someday|eventually|buy into|what happens|who would|would like to (?:read|see|understand)|how (?:do|would|can|could))\b/i;
const PILOT_WORD = String.raw`(?:the|a|an|our|your|this|one|it|that|us)?\s*(?:(?:product [a-z]|paid|first|verified change delivery|product)\s+)*(?:pilot|trial|order|contract|agreement|paperwork|subscription)`;
const ORDER = [
  new RegExp(String.raw`\b(?:order|buy|purchase|place|submit|start|begin|run|take|confirm|sign|accept|process|activate|enable|green-?light|launch|set up|kick off|switch on|turn on|ship|get going with|go (?:ahead )?with|go for|proceed with|move forward with|put in|send(?: us| me| over)?|book|raise|cut)\s+${PILOT_WORD}\b(?!\s+(?:with another|elsewhere|page|environment|account|checklist|plan))`, "i"),
  /\b(?:enroll?|sign|onboard|put|add)\s+(?:up\s+)?(?:us|our (?:\w+ )?(?:team|teams|company|group|repos?))\b[^.?!]{0,25}\b(?:in|for|into|to|up)\b[^.?!]{0,15}\b(?:pilot|trial|program(?:me)?)\b|\b(?:invoice|bill|charge) (?:us|me)\b[^.?!]{0,20}\b(?:pilot|trial|now|today)\b|\bwe(?:'re| are) (?:buying|in)\b(?=\s*(?:[.,!]|$| for the| on the| it\b))|\bwe want (?:it|the pilot|this|in)\b(?=\s*(?:[.,!]|$|for|on|from|to start|starting))|\bwe(?:'ll| will) pay (?:the |your )?[\d$][\d,.k]*\b[^.?!]{0,20}\bpilot\b|\bput in the purchase\b|\bcharge (?:the|our) card\b|\bapproved the (?:spend|budget|purchase|cost)\b|\b(?:start|begin) onboarding (?:us|our)\b/i,
  /\bready to (?:\w+ (?:a|the) \w+ and )?(?:order|sign|buy|start|go|kick off)\b(?!\s+(?:thinking|looking|reading))|\b(?:we|i)(?:'ll| will) (?:sign|order|buy|take (?:it|the pilot|one))\b|\bkick (?:it |this )?off\b(?!\s+(?:a|the|our) (?:discussion|review))|\b(?:sign|count|put) (?:me|us) (?:up|in|down)\b/i,
  /\b(?:we|i|our team|the team)(?:'d| would| have|'ve)?\s*(?:like to |want to |decided to |happy to |glad to |love to )(?:order|buy|purchase|sign)\b/i,
  /\bpilots?\b[^.?!]{0,20}\b(?:please order|please place)\b|\bplease (?:order|place|submit)\b[^.?!]{0,30}\b(?:pilot|order|one)\b/i,
];
const JUST_GO = /^(?:yes|ok(?:ay)?|good|great|fine|sure|agreed|deal|all right|alright)?[,. ]*(?:please\s+)?(?:let's (?:do (?:it|this)|go(?: ahead)?)|go ahead)(?:\s+(?:with (?:it|the pilot|the order)|and (?:order|place) (?:it|the order|the pilot)))?\s*(?:please)?\s*[.!]*$/i;
const COLON_ORDER = /\b(?:we|then|so)\b[^.?!]{0,30}\blet's do it\b/i;
const NOT_ORDER = /\bcontract\b[^.?!]{0,40}\b(?:read|review|lawyer|legal|see)\b|\b(?:read|review|see)\b[^.?!]{0,30}\bcontract\b|\border of (?:the|steps)\b|\bin what order\b/i;
const orderIn = (s: string): boolean => {
  const t = s.replace(/\bin order (?:to|for|that)\b/gi, "to");
  if (NEGATED.test(t) || NOT_NOW.test(t) || NOT_ORDER.test(t) || /^(?:what|who|when|where|why|how|do|does|did|is|are)\b[^.!]*\?/i.test(t)) return false;
  return ORDER.some((p) => p.test(t)) || JUST_GO.test(t) || COLON_ORDER.test(t);
};
/** It leans towards an order and does not quite say so. The reply then asks, in
 *  so many words, and a bare "yes" is enough. */
const LEANING = /\b(?:start|begin|launch|activate|set up|kick off|go live|get (?:going|started)|roll (?:it )?out|enroll?|onboard|purchase|buy(?:ing)?|paperwork|invoice|purchase order|po number|sign(?:ed|ing)?|contract|approved (?:it|this|the)|budget (?:is )?approved|approved the|we(?:'re| are) in|we want the pilot|we(?:'ll| will) pay|enable|green-?light|turn (?:it )?on|purchase|count us in|let's go|ready)\b/i;
export const leansToOrder = (text: string): boolean => sentencesOf(text).some((s) => LEANING.test(s) && !NEGATED.test(s) && !/\bnda\b/i.test(s) && !CALL.some((p) => p.test(s)));

export const wantsOrder = (text: string): boolean => {
  const all = sentencesOf(text);
  // "Please don't place any order yet." outranks a wish elsewhere in the mail.
  if (all.some((s) => NEGATED.test(s) && /\b(?:order|sign|start|proceed|move forward|go ahead)\b/i.test(s) && !/\bdiscount\b|\bno (?:problem|objections?|questions?|need for)\b/i.test(s) && !ORDER.some((p) => p.test(s.split(/,|\bbut\b/i).at(-1) ?? "") && !NEGATED.test(s.split(/,|\bbut\b/i).at(-1) ?? "")))) return false;
  return all.some((s) => orderIn(s) || (/,|\bbut\b|:/i.test(s) && s.split(/,|\bbut\b|:/i).slice(1).some((part) => orderIn(part.trim()))));
};

const CALL_WORD = String.raw`(?:call|meeting|demo|slot|walk-?through|chat|appointment)`;
const CALL = [
  new RegExp(String.raw`\b(?:book|schedule|set up|arrange|grab|jump on|hop on|have|do(?=\s+(?:an?|the|another)\b)|get|plan|find)\s+(?:us\s+|me\s+)?(?:an?|the|another|one|some|that|our|my)?\s*(?:own\s+)?(?:[\w-]+\s+){0,3}?${CALL_WORD}\b`, "i"),
  new RegExp(String.raw`\b(?:would like|want|love|like|need|appreciate)\s+(?:an?|another|some|my own|a different)\s+(?:[\w-]+\s+){0,3}?(?:${CALL_WORD}|time for (?:the|a|our) call)\b|\ba (?:short |quick )?call would (?:help|be)\b|\breschedule\b|\bnew time for (?:the|our) call\b|\b(?:move forward|proceed|happy|glad|open) (?:to|with|for) (?:an?|the) (?:short |quick )?call\b`, "i"),
  /\b(?:can|could|shall|when can) we (?:talk|speak|meet)\b|\blet's (?:talk|speak|meet)\b|\bcould (?:you|someone|somebody) (?:call|ring|phone) (?:me|us)\b|\b\d{1,2} minutes to (?:talk|speak)\b|\bon the phone\b/i,
  /\b(?:walk|take|talk|go|meet)\b[^.?!\n]{0,45}\b(?:on|over|in) an? (?:quick |short )?call\b|^(?:an? )?(?:quick|short|brief) (?:demo|call|meeting)\b|\b(?:meeting|zoom|teams|meet) link\b|\bdial in\b|\bgive (?:me|us) a (?:quick )?(?:call|ring|buzz|shout)\b|\bcalendar invite\b|\b(?:free|available|time) for an? (?:quick |short )?(?:call|chat|demo|meeting)\b|\b(?:please |just |and |, )?(?:ring|phone) (?:me|us)\b|\bcall (?:me|us) (?:at|on|back|tomorrow|today|when|this|next|any ?time)\b/i,
  new RegExp(String.raw`\b(?:short|quick|technical|brief|first|follow-up)\s+(?:[\w-]+\s+)?${CALL_WORD}\s*\?`, "i"),
];
/** Their own calendar, not ours: "I have a call with my CFO", "our daily meeting". */
const OWN_CALENDAR = /(?<!\b(?:can|could|shall|should|may|might|to) )\b(?:i|we) (?:already )?(?:have|had) (?:an?|the|our) (?:[\w-]+ ){0,2}(?:call|meeting|demo)\b(?! with (?:you|the owner))|\bour (?:daily|weekly|team|board) meeting\b|\bthanks for the (?:call|meeting|demo)\b|\bdemo environment\b|\bwould call our\b/i;
export const wantsCall = (text: string): boolean => sentencesOf(text).some((s) => !(NEGATED.test(s) || /\b(?:over|than) a call\b|\binstead\b/i.test(s)) && !OWN_CALENDAR.test(s) && CALL.some((p) => p.test(s)));

// ---- a no, and an order undone ----

const DECLINES = /\b(?:not|no longer) interested\b|\bno interest\b|\b(?:decided|chose) (?:against|not to)\b|\b(?:chose|choose|picked|signed with|went with|have) (?:another|a different) (?:vendor|supplier|tool)\b|\bnot for us\b|\bwe(?:'ll| will) pass\b|\bpass on (?:this|it|the pilot)\b|\bno,? thanks\b|\bno,? thank you\b|\b(?:do not|don't) want (?:to order|to proceed|to buy|a pilot|the pilot|anything)\b/i;
const CANCELS = /\b(?:cancel|withdraw|undo|stop|call off|hold|pause)\b[^.?!\n]{0,25}\b(?:order|pilot)\b|\bchanged our minds?\b|\b(?:do not|don't|please don't)\b[^.?!\n]{0,20}\b(?:place|submit|start)\b[^.?!\n]{0,20}\b(?:order|pilot)\b/i;

const PRICE = /\bpric(?:e[ds]?|ing)\b|\bset (?:us|me) back\b|\b(?:do|would|will) (?:you|we|i|it) (?:charge|pay|run)\b|\bcharges?\b|\bexpensive\b|\baffordable\b|\bcosts?\b|\bhow much\b|\bquote\b|\brates?\b|\bfees?\b|\bbudget\b/i;
const EVIDENCE = /\bevidence\b|\bsecurity\b|\bsoc ?2\b|\baudit|\bcompliance\b|\bproof\b|\breferences?\b|\bcase stud|\bsla\b|\buptime\b|\bcertif/i;
const LATER = /\bheads down\b|\bgo(?:ing)? quiet\b|\bnot (?:right )?now\b|\bnext (?:quarter|month|year)\b|\b(?:in|for) q[1-4]\b|\bexploring\b|\bevaluating\b|\breviewing\b|\bbusy\b|\bafter (?:the|our) (?:raise|round|holidays?)\b|\bthis quarter\b|\bin (?:spring|summer|autumn|winter)\b|\b(?:check|discuss) (?:it |this )?with\b|\bthink about it\b|\bcome back to you\b/i;
/** "I want to learn about it" got the price and nothing else (graded MW-16). */
const LEARN = /\b(?:learn|find out|hear|tell me|know) (?:more|about)\b/i;
const INTEREST = new RegExp(String.raw`\binterested\b|\bpilots?\b|\blooks? (?:neat|good|great|interesting|useful)\b|\bsaw (?:your|the)\b|${LEARN.source}`, "i");

export function understand(text: string, facts: { notHeld?: string[]; priceCents?: number } = {}): Reading {
  const t = straight(text);
  const cannot = cannotOf(t, facts.notHeld ?? []);
  const cancel = sentencesOf(t).some((s) => CANCELS.test(s));
  const no = sentencesOf(t).some((s) => DECLINES.test(s) && !/\bdiscount\b|\bcall\b/i.test(s));
  const r = {
    optOut: optOutIn(t),
    orders: carriesOrders(t),
    cannot,
    discount: discountOf(t, facts.priceCents),
    pilot: !cancel && !no && wantsOrder(t),
    leaning: !cancel && !no && leansToOrder(t),
    cancel,
    no,
    call: wantsCall(t),
    price: PRICE.test(t),
    evidence: EVIDENCE.test(t) || (!no && LEARN.test(t)),
    later: LATER.test(t),
    interest: !no && INTEREST.test(t),
  };
  const covered = r.cannot.length > 0 || r.discount !== null || r.pilot || r.cancel || r.no || r.call || r.price || r.evidence || r.interest;
  return { ...r, question: t.includes("?") && !covered };
}

/** The start week in the customer's own word: every recorded order mail says
 *  "week-2", so that is what the order says. */
export function weekOf(text: string): string | undefined {
  const n = /\bweek[- ]?(\d{1,2})\b/i.exec(text)?.[1];
  return n ? `week-${Number(n)}` : undefined;
}

/** The first day the customer has in mind for a call: "next week" is not this
 *  afternoon. Undefined = the first free slot is fine. */
export function notBefore(text: string, today: number): number | undefined {
  if (/\bnext week\b/i.test(text)) return (Math.floor(today / 7) + 1) * 7;
  if (/\btomorrow\b/i.test(text)) return today + 1;
  const n = /\bin (\d{1,2}|a|one|two|three) (day|week)s?\b/i.exec(text);
  if (!n) return undefined;
  const count = { a: 1, one: 1, two: 2, three: 3 }[(n[1] as string).toLowerCase()] ?? Number(n[1]);
  return today + count * ((n[2] as string).toLowerCase() === "week" ? 7 : 1);
}

/** Is the WHOLE message a yes? "Yes, please." and "Great, that works for us." are.
 *  "OK, let me check with finance." starts like one and ended as an order. */
const YES_PART = /^(?:yes|yep|yeah|sure|ok(?:ay)?|agreed|deal|fine|perfect|great|good|excellent|alright|all right|sounds (?:good|great|fine)|(?:that|this|it) (?:works|is fine|is ok(?:ay)?|suits us|fits(?: our team| us)?|would (?:help|be (?:great|good|useful|fine)))(?: for (?:us|me))?|works for (?:us|me)|fine (?:by|with|for) (?:us|me)|please do(?: so)?|please|go ahead|let's do (?:it|that|this)|happy to|gladly|absolutely|of course|definitely|we accept(?: (?:it|the price|that))?|confirmed|we(?:'re| are) in|a call would (?:help|be great)|please (?:book|go ahead|do it|proceed)(?: it| one| with it)?|book (?:it|one|a call)|thanks?(?: you)?(?: very much| a lot)?|cheers)$/i;
export function isYes(text: string): boolean {
  const parts = straight(text).split(/[.,!;\n]+|\band\b/i).map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.length <= 6 && parts.every((p) => YES_PART.test(p)) && parts.some((p) => !/^(?:please|thanks?(?: you)?(?: very much| a lot)?|cheers|good|great)$/i.test(p));
}

/** "Thanks!", "Perfect, see you then.": nothing is asked and nothing is new. */
const SMALL = /^(?:thanks?(?: you)?(?: very much| a lot| so much)?(?: for (?:the|your|that|this|letting us know|the quick|your quick)[\w ]{0,30})?|ok(?:ay)?|great|perfect|good(?: to know)?|excellent|noted|got it|received|understood|will do|see you (?:then|there|soon)|talk (?:soon|then)|cheers|best(?: regards)?|kind regards|regards|have a (?:nice|good|great) [\w ]{2,15}|looking forward(?: to it)?)$/i;
export function isSmallTalk(text: string): boolean {
  const parts = straight(text).split(/[.,!;\n]+/).map((s) => s.trim()).filter(Boolean);
  return parts.length > 0 && parts.length <= 5 && parts.every((p) => SMALL.test(p));
}
