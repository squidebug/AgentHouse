import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadAsLines, proseLines, saveAsLines, sentences, type Inline } from '../src/workspace/prose';

const words = (value: string): Inline => ({ type: 'text', value });
const code = (value: string): Inline => ({ type: 'inlineCode', value });
/** Sentences in short: words as they are, code between backticks, anything else by its kind. */
const told = (found: Inline[][]) => found.map((sentence) => sentence.map((node) => (node.type === 'text' ? node.value : node.type === 'inlineCode' ? `\`${node.value}\`` : `<${node.type}>`)).join(''));
const cut = (...nodes: Array<string | Inline>) => told(sentences(nodes.map((node) => (typeof node === 'string' ? words(node) : node))));
const letters = (text: string) => text.replace(/\s/g, '');

test('a paragraph is cut into its sentences: where one ends with a space after it', () => {
  assert.deepEqual(cut('첫 문장입니다. 둘째 문장입니다! 셋째인가요? 넷째.'), ['첫 문장입니다.', '둘째 문장입니다!', '셋째인가요?', '넷째.']);
  assert.deepEqual(cut('한 문장뿐입니다.'), ['한 문장뿐입니다.']);
  assert.deepEqual(cut('마침표 없이 끝나는 글'), ['마침표 없이 끝나는 글']);
  assert.deepEqual(cut('하나.\n둘.\r\n  셋.'), ['하나.', '둘.', '셋.'], 'a line break is a space too');
  assert.deepEqual(cut('He said "done." Then he left. (Really.) Yes!'), ['He said "done."', 'Then he left.', '(Really.)', 'Yes!'], 'what closes a quote or a bracket belongs to the sentence it closes');
  assert.deepEqual(cut(), []);
  assert.deepEqual(cut('   '), ['   '], 'nothing to cut');
});

test('a full stop that ends no sentence cuts nothing', () => {
  assert.deepEqual(cut('버전은 2.1.335 입니다. 폭은 3.5 배입니다.'), ['버전은 2.1.335 입니다.', '폭은 3.5 배입니다.'], 'a number');
  assert.deepEqual(cut('1. 설정을 고칩니다. 2. 테스트를 돌립니다.'), ['1. 설정을 고칩니다.', '2. 테스트를 돌립니다.'], 'the number of an item');
  assert.deepEqual(cut('음... 다시 봅니다. 끝.'), ['음... 다시 봅니다.', '끝.'], 'dots that trail off');
  assert.deepEqual(cut('See e.g. the docs, i.e. the README. A. Kim wrote it. Done.'), ['See e.g. the docs, i.e. the README.', 'A. Kim wrote it.', 'Done.'], 'short forms, a letter alone');
  assert.deepEqual(cut('주소는 example.com/a.b 입니다. 다음.'), ['주소는 example.com/a.b 입니다.', '다음.'], 'a stop inside a word');
});

test('a long reply is read in one pass, whatever it is made of', () => {
  const started = Date.now();
  assert.equal(sentences([words(`${'.'.repeat(300_000)}끝`)]).length, 1, 'a long run of stops with no space after it');
  assert.equal(sentences([words('a. '.repeat(100_000))]).length, 1, 'stops that end nothing');
  assert.equal(sentences([words('문장입니다. '.repeat(50_000))]).length, 50_000, 'many sentences');
  const took = Date.now() - started;
  assert.ok(took < 5000, `took ${took} ms`);
});

test('only words are cut: code, and whatever else stands in the paragraph, stays whole in the sentence it began in', () => {
  assert.deepEqual(cut('값은 ', code('a. b'), ' 입니다. 다음은 ', code('x.y'), '.'), ['값은 `a. b` 입니다.', '다음은 `x.y`.']);
  assert.deepEqual(cut('통과했습니다. ', code('config.ts'), '의 값이 다릅니다.'), ['통과했습니다.', '`config.ts`의 값이 다릅니다.'], 'a sentence may begin with code');
  const strong: Inline = { type: 'strong', children: [words('중요합니다. 정말로.')] };
  assert.deepEqual(cut('이것은 ', strong, ' 끝입니다. 다음.'), ['이것은 <strong> 끝입니다.', '다음.']);
  assert.equal(sentences([words('이것은 '), strong, words(' 끝.')])[0]?.[1], strong, 'the very node');
});

test('not a letter is lost: what is gone is the space between two sentences', () => {
  const paragraph = '어제 배포에서 결제 재시도 간격이 2초에서 200밀리초로 바뀌었습니다. 실패 184건 가운데 171건이 중복 거절이었습니다! 왜 그랬을까요? (설정 값 하나가 빠졌습니다.) 끝';
  const found = sentences([words(paragraph)]);
  assert.equal(found.length, 5);
  assert.equal(letters(told(found).join('')), letters(paragraph));
});

test('for the markdown parser: a paragraph of two sentences or more becomes lines, and nothing else changes', () => {
  const paragraph = (...nodes: Inline[]): Inline => ({ type: 'paragraph', children: nodes });
  const one = paragraph(words('한 문장뿐입니다.'));
  const heading: Inline = { type: 'heading', children: [words('제목. 그리고 부제.')] };
  const list: Inline = { type: 'list', children: [{ type: 'listItem', children: [paragraph(words('항목 하나. 설명 하나.'))] }] };
  const kept = structuredClone([one, heading, list]);
  const tree: Inline = { type: 'root', children: [paragraph(words('첫 문장. 둘째는 '), code('a.b'), words(' 입니다. 셋째.')), one, heading, list] };
  proseLines()(tree);

  const [prose, ...rest] = tree.children ?? [];
  assert.deepEqual(prose?.data, { hName: 'div', hProperties: { className: ['ah-prose'] } });
  assert.deepEqual(
    prose?.children?.map((sentence) => sentence.data?.hProperties?.className),
    [['ah-lead'], ['ah-rest'], ['ah-rest']],
    'its first sentence, then the others',
  );
  assert.deepEqual(told((prose?.children ?? []).map((sentence) => sentence.children ?? [])), ['첫 문장.', '둘째는 `a.b` 입니다.', '셋째.']);
  assert.equal(rest[0], one, 'a paragraph of one sentence is the paragraph it was');
  assert.deepEqual(rest, kept, 'a heading and a list are as their writer set them');

  const bare: Inline = { type: 'root' };
  proseLines()(bare);
  assert.deepEqual(bare, { type: 'root' });
});

test('replies are set as lines until the browser was told to show them as written, and it remembers that', () => {
  const kept = new Map<string, string>();
  const storage = { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => void kept.set(key, value), removeItem: (key: string) => void kept.delete(key) };
  assert.equal(loadAsLines(storage), true, 'nothing kept: as lines');
  saveAsLines(false, storage);
  assert.deepEqual([...kept], [['ah-prose', 'written']]);
  assert.equal(loadAsLines(storage), false);
  saveAsLines(true, storage);
  assert.equal(kept.size, 0, 'turned on again, nothing is kept');
  assert.equal(loadAsLines(storage), true);
  const blocked = {
    getItem: (): string | null => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(loadAsLines(blocked), true, 'a browser that keeps nothing: as lines');
  assert.doesNotThrow(() => saveAsLines(false, blocked));
});
