// How the running prose of a reply is set to be read: a paragraph as its first
// sentence, and the rest of it a sentence to a line under that. Worked out by
// rule from the words as they are: none is rewritten, left out or added, and no
// model is asked. Free of React, so it can be tested directly.

/** A node of a parsed reply, as far as this needs to know one: words (`text`, with its `value`), or anything else. */
export interface Inline {
  type: string;
  value?: string;
  children?: Inline[];
  /** What the node becomes when drawn, for a node the markdown parser has no kind for. */
  data?: { hName?: string; hProperties?: { className?: string[] } };
}

// A sentence may end at one of these (and what closes a quote or a bracket after it), with a space next.
const STOPS = '.!?';
const CLOSERS = '"\'”’)]';
const SPACE = /\s/;
// A full stop after one of these ends no sentence: a short number ("1. first"), a letter alone ("A. Kim"), a short form.
const NO_END_AFTER = /(?:^|[\s(])(?:\d{1,2}|[A-Za-z]|e\.g|i\.e|vs|cf|No|Fig)$/;
// How far back such a word is looked for: farther than the longest of them.
const LOOK_BACK = 8;

/**
 * Where the sentence that begins at `from` ends in these words (the place after it), or -1: what is
 * left is one sentence, or less than one. Read in one pass, letter by letter: a reply may be long,
 * and a pattern that tries again from every stop of a long run of them takes its length squared.
 */
function endOfSentence(words: string, from: number): number {
  for (let at = from; at < words.length; at += 1) {
    if (!STOPS.includes(words[at]!)) continue;
    let end = at + 1;
    while (end < words.length && STOPS.includes(words[end]!)) end += 1;
    while (end < words.length && CLOSERS.includes(words[end]!)) end += 1;
    // Dots that trail off end nothing. Where it is not sure, a sentence is left whole: a line too long reads better than one cut in two.
    const trailsOff = words[at] === '.' && words[at + 1] === '.';
    const afterShortForm = words[at] === '.' && NO_END_AFTER.test(words.slice(Math.max(from, at - LOOK_BACK), at));
    if (end < words.length && SPACE.test(words[end]!) && !trailsOff && !afterShortForm) return end;
    at = end - 1;
  }
  return -1;
}

/**
 * The sentences of a paragraph, each the run of nodes it is made of. Only words are cut, and only
 * between two sentences, where the space between them goes: code, a link and whatever else stands
 * in the paragraph stays whole, in the sentence it began in.
 */
export function sentences(nodes: Inline[]): Inline[][] {
  const found: Inline[][] = [[]];
  for (const node of nodes) {
    if (node.type !== 'text' || typeof node.value !== 'string') {
      found.at(-1)!.push(node);
      continue;
    }
    const words = node.value;
    let from = 0;
    for (;;) {
      const end = endOfSentence(words, from);
      if (end === -1) {
        if (from < words.length) found.at(-1)!.push({ ...node, value: words.slice(from) });
        break;
      }
      found.at(-1)!.push({ ...node, value: words.slice(from, end) });
      // The next sentence begins after the space between the two.
      from = end;
      while (from < words.length && SPACE.test(words[from]!)) from += 1;
      found.push([]);
    }
  }
  return found.filter((sentence) => sentence.length > 0);
}

const WRITTEN_KEY = 'ah-prose';

/** Whether replies are set as lines in this browser: they are, until the user asks for them as they were written. */
export function loadAsLines(storage: Pick<Storage, 'getItem'> | undefined = globalThis.localStorage): boolean {
  try {
    return storage?.getItem(WRITTEN_KEY) !== 'written';
  } catch {
    return true;
  }
}

export function saveAsLines(on: boolean, storage: Pick<Storage, 'setItem' | 'removeItem'> | undefined = globalThis.localStorage): void {
  try {
    if (on) storage?.removeItem(WRITTEN_KEY);
    else storage?.setItem(WRITTEN_KEY, 'written');
  } catch {
    // private windows and blocked storage: the choice lasts until the page is closed
  }
}

const line = (name: string, nodes: Inline[]): Inline => ({ type: 'proseLine', data: { hName: 'div', hProperties: { className: [name] } }, children: nodes });

/**
 * For the markdown parser (a remark plugin). A paragraph of a reply that is two sentences or more
 * becomes a block of lines (`ah-prose`): its first sentence (`ah-lead`), then each of the others
 * (`ah-rest`). A paragraph of one sentence stays a paragraph, and so does one in a list, a quote or
 * a table: those are set as their writer set them.
 */
export function proseLines() {
  return (tree: Inline): void => {
    if (!tree.children) return;
    tree.children = tree.children.map((node) => {
      if (node.type !== 'paragraph' || !node.children) return node;
      const [first, ...others] = sentences(node.children);
      if (!first || !others.length) return node;
      return { type: 'prose', data: { hName: 'div', hProperties: { className: ['ah-prose'] } }, children: [line('ah-lead', first), ...others.map((sentence) => line('ah-rest', sentence))] };
    });
  };
}
