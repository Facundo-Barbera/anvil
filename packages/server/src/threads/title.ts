const LONGEST = 48;
// Where the first line of a prompt is cut when a thread is created without a title.
const CUT = 80;

const OPENINGS = [
  /^(?:hi|hello|hey)\b(?: there)?[\s,.!]*/i,
  /^(?:(?:can|could|would) you|i (?:want|need|would like) you to|please|kindly)[\s,]+/i,
  /^(?:goal|task|todo|context)\s*:\s*/i,
  // How to answer says nothing about what is asked.
  /^(?:reply|answer|respond)\b[^:]{0,60}:\s*/i,
];
const LOOSE_END = /[\s,;:]+(?:a|an|and|are|as|at|by|for|from|if|in|is|it|of|on|or|so|that|the|then|to|when|which|who|with|without|using)$/i;

// A phrase that was probably cut in the middle: "in every size that browsers".
const LOOSE_PHRASE = /\s(?:after|against|at|by|for|from|in|of|on|that|when|which|who|with|without|using)(?:\s+\S+){1,2}$/i;

// Threads are named after their prompt. This is the part of it that tells one from another.
export function shortTitle(title: string) {
  let name = title.trim().split("\n")[0].replace(/^[#>*\-\s]+|[*`]/g, "");
  if (title.length >= CUT) name = name.replace(/\s+\S*$/, "");
  for (let before = ""; before !== name; ) {
    before = name;
    for (const opening of OPENINGS) name = name.replace(opening, "") || name;
  }
  name = name.split(/(?<=[^.\s]{2})[.!?](?:\s|$)/)[0];
  if (name.length > LONGEST) {
    const clause = name.slice(0, LONGEST + 1).split(/[,;:](?=\s)|\s(?=\(|and |so that |because )/)[0];
    if (clause.length >= LONGEST / 3 && clause.length <= LONGEST) name = clause;
    else {
      const cut = name.slice(0, LONGEST + 1).replace(/\s+\S*$/, "");
      const whole = cut.replace(LOOSE_PHRASE, "");
      name = whole.length >= LONGEST / 2 ? whole : cut;
    }
  }
  for (let before = ""; before !== name; ) {
    before = name;
    name = name.replace(LOOSE_END, "").replace(/[\s,;:]+$/, "");
  }
  return name ? name[0].toUpperCase() + name.slice(1) : title;
}
