const { ApiError } = require("./gallery");

const mostPhrases = 8;
/** How much of the likeness to an unwanted thing is taken off. It only moves a photo down. */
const unwantedShare = 0.5;
/** How many of its best photos each side of OR has among the first results, if there is room. */
const ownPlaces = 2;
/**
 * How alike a photo and a text must be. They were measured in #279 and belong to the model: measure them again when
 * `fingerprintVersion` changes.
 */
const strongFrom = 0.09;
const possibleFrom = 0.065;
/** A photo this much like an unwanted thing is never a strong match. */
const unwantedFrom = 0.08;

const unclear = (message) => new ApiError(400, message, "q", "unclear_search");
const missingWord = () => unclear("Something is missing. Put a word on both sides of AND and OR, and after NOT or !");
const bracketProblem = () => unclear("The brackets do not match. Each ( needs a ) after it.");

/** Splits a search into operators, brackets and words. A "!" counts only in front of something. */
function partsOf(q) {
  return [...q.matchAll(/[()]|(!)(?=[\s!]*[^\s!)])|[^\s()]+/g)].map(([text, not]) =>
    not ? { type: "NOT" } : /^(AND|OR|NOT|[()])$/.test(text) ? { type: text } : { type: "word", text });
}

/** Reads the parts as a tree of phrases, NOT, AND and OR, in this order. Without an operator between two of them, AND is meant. */
function readTree(parts) {
  let at = 0;
  const next = () => parts[at]?.type;

  function readOne() {
    if (next() === "NOT") {
      at++;
      const item = readOne();
      return item.type === "NOT" ? item.items[0] : { type: "NOT", items: [item] };
    }
    if (next() === "(") {
      at++;
      const item = readOr();
      if (next() !== ")") throw bracketProblem();
      at++;
      return item;
    }
    const words = [];
    while (next() === "word") words.push(parts[at++].text);
    if (!words.length || words.some((word) => /^!+$/.test(word))) throw missingWord();
    return { type: "phrase", text: words.join(" ") };
  }

  function readGroup(type, readItem, goesOn) {
    const items = [];
    do {
      const item = readItem();
      items.push(...item.type === type ? item.items : [item]);
    } while (goesOn());
    return items.length > 1 ? { type, items } : items[0];
  }

  const skip = (type) => {
    if (next() !== type) return false;
    at++;
    return true;
  };
  const readAnd = () => readGroup("AND", readOne, () => skip("AND") || ["NOT", "(", "word"].includes(next()));
  const readOr = () => readGroup("OR", readAnd, () => skip("OR"));

  const tree = readOr();
  if (at < parts.length) throw bracketProblem();
  return tree;
}

/** How a tree was understood, in words. */
function describe({ type, text, items }) {
  if (type === "phrase") return text;
  const inBrackets = (item) => item.type === "phrase" ? item.text : `(${describe(item)})`;
  if (type === "NOT") return `without ${inBrackets(items[0])}`;
  if (type === "OR") return items.map(inBrackets).join(" or ");
  const wanted = items.filter((item) => item.type !== "NOT").map(inBrackets).join(" and ");
  return [wanted, ...items.filter((item) => item.type === "NOT").map(describe)].filter(Boolean).join(", ");
}

const unique = (texts) => [...new Map(texts.map((text) => [text.toLowerCase(), text])).values()];

/** Writes a tree as sides of one OR, each with what a photo should show and what not. */
function sidesOf({ type, text, items }, negated = false) {
  if (type === "phrase") return [negated ? { wanted: [], unwanted: [text] } : { wanted: [text], unwanted: [] }];
  if (type === "NOT") return sidesOf(items[0], !negated);
  const parts = items.map((item) => sidesOf(item, negated));
  // Not (a and b) is: not a, or not b. Not (a or b) is: not a, and not b.
  if ((type === "OR") !== negated) return parts.flat();
  return parts.reduce((sides, others) => sides.flatMap((side) => others.map((other) => ({
    wanted: unique([...side.wanted, ...other.wanted]), unwanted: unique([...side.unwanted, ...other.unwanted]),
  }))));
}

/**
 * Reads a photo search with AND, OR, NOT or !, and brackets. Each side is what a photo may show, with things that it
 * should not show. A search without operators is one phrase as it was typed, and is not explained.
 */
function readSearch(q) {
  const parts = partsOf(q);
  if (!parts.some(({ type }) => ["AND", "OR", "NOT"].includes(type))) return { sides: [{ wanted: [q], unwanted: [] }] };
  const tree = readTree(parts);
  const phrases = parts.filter(({ type }, index) => type === "word" && parts[index - 1]?.type !== "word");
  if (phrases.length > mostPhrases) throw unclear(`Use at most ${mostPhrases} words or phrases with AND, OR and NOT.`);
  const sides = sidesOf(tree);
  if (sides.some(({ wanted }) => !wanted.length)) throw unclear("Say what to look for as well, for example: dog AND !cat");
  return { sides, understood: describe(tree) };
}

/** The fingerprints to compare photos with. Each side has the places of its own ones among them. */
async function fingerprintsOf(sides, describeText) {
  const places = new Map();
  const fingerprints = [];
  // One after the other, because the server has one processor core.
  const placeOf = async (text) => {
    if (!places.has(text)) places.set(text, fingerprints.push(await describeText(text)) - 1);
    return places.get(text);
  };
  const placed = [];
  for (const { wanted, unwanted } of sides) {
    // The model understands "a and b" better than two separate comparisons.
    const side = { wanted: await placeOf(wanted.join(" and ")), unwanted: [] };
    for (const text of unwanted) side.unwanted.push(await placeOf(text));
    placed.push(side);
  }
  return { fingerprints, sides: placed };
}

/** How well a photo fits one side in words. `likeness` is how alike it is to each fingerprint. */
function matchOf(likeness, { wanted, unwanted }) {
  const mostUnwanted = Math.max(-1, ...unwanted.map((place) => likeness[place]));
  if (likeness[wanted] < possibleFrom || mostUnwanted >= strongFrom) return "weak";
  return likeness[wanted] >= strongFrom && mostUnwanted < unwantedFrom ? "strong" : "possible";
}

/** The score of a photo for each side, and its match, which is that of the side that fits best. */
function rate(likeness, sides) {
  const matches = sides.map((side) => matchOf(likeness, side));
  return {
    scores: sides.map(({ wanted, unwanted }) =>
      unwanted.reduce((score, place) => score - unwantedShare * likeness[place], likeness[wanted])),
    match: ["strong", "possible"].find((match) => matches.includes(match)) ?? "weak",
  };
}

/** Puts weak matches after all others, because people see them only when they ask for them. */
const weakLast = (ranking) => [...ranking.filter(({ match }) => match !== "weak"), ...ranking.filter(({ match }) => match === "weak")];

/**
 * Puts photos in order, the best first. `scores` of a photo has one score for each side. The scores of a common word are
 * higher than those of a rare one, so each side is measured against its own average, and has places among the first
 * results. This works with the scores of any model. Only pass photos that the person can see, because each counts.
 */
function rankPhotos(photos, firstResults) {
  const byKey = (a, b) => a.rowKey < b.rowKey ? -1 : 1;
  const sideCount = photos[0]?.scores.length ?? 0;
  if (sideCount < 2) return photos.toSorted((a, b) => b.scores[0] - a.scores[0] || byKey(a, b));

  const best = new Map(photos.map((photo) => [photo, -Infinity]));
  const first = new Set();
  const own = Math.min(ownPlaces, Math.floor(firstResults / sideCount));
  for (let side = 0; side < sideCount; side++) {
    const average = photos.reduce((sum, { scores }) => sum + scores[side], 0) / photos.length;
    const spread = Math.sqrt(photos.reduce((sum, { scores }) => sum + (scores[side] - average) ** 2, 0) / photos.length) || 1;
    for (const photo of photos) best.set(photo, Math.max(best.get(photo), (photo.scores[side] - average) / spread));
    for (const photo of photos.toSorted((a, b) => b.scores[side] - a.scores[side] || byKey(a, b)).slice(0, own)) first.add(photo);
  }
  const ranking = photos.toSorted((a, b) => best.get(b) - best.get(a) || byKey(a, b));
  for (const photo of ranking) {
    if (first.size >= firstResults) break;
    first.add(photo);
  }
  return [...ranking.filter((photo) => first.has(photo)), ...ranking.filter((photo) => !first.has(photo))];
}

module.exports = { fingerprintsOf, rankPhotos, rate, readSearch, weakLast };
