import { SORT_KEY, uuidv7 } from '../../common/ids';
import { slugify } from '../courses/courses.service';
import { safeFilename } from '../media/media.service';
import { quizProblems } from '../quizzes/quizzes.service';
import { nest } from './content.service';

const q = (id: string, questionType: string, correct: boolean[]) => ({ id, questionType, options: correct.map((isCorrect) => ({ isCorrect })) });

describe('quizProblems (mirrors sp_check_node_publishable)', () => {
  it('flags every rule', () => {
    expect(quizProblems([])).toEqual([{ questionId: null, problem: 'NO_QUESTIONS' }]);
    expect(quizProblems([q('a', 'SINGLE_CHOICE', [true])])).toEqual([{ questionId: 'a', problem: 'TOO_FEW_OPTIONS' }]);
    expect(quizProblems([q('b', 'SINGLE_CHOICE', [true, true])])).toEqual([{ questionId: 'b', problem: 'NEED_ONE_CORRECT' }]);
    expect(quizProblems([q('c', 'TRUE_FALSE', [true, false, false])])).toEqual([{ questionId: 'c', problem: 'TRUE_FALSE_TWO_OPTIONS' }]);
    expect(quizProblems([q('d', 'MULTIPLE_CHOICE', [false, false])])).toEqual([{ questionId: 'd', problem: 'NEED_A_CORRECT' }]);
    expect(quizProblems([q('e', 'MULTIPLE_CHOICE', [true, true, false]), q('f', 'TRUE_FALSE', [false, true])])).toEqual([]);
  });
});

it('slugify keeps Latin words and falls back for Bangla titles', () => {
  expect(slugify('  Spoken English: Basics (2026)! ')).toBe('spoken-english-basics-2026');
  expect(slugify('Café Français')).toBe('cafe-francais');
  expect(slugify('বাংলা ব্যাকরণ')).toBe('course');
});

it('safeFilename strips path tricks and odd characters', () => {
  expect(safeFilename('../../etc/passwd')).toBe('.._.._etc_passwd');
  expect(safeFilename('নোট (1).pdf')).toBe('1_.pdf');
  expect(safeFilename('')).toBe('file');
});

it('nest builds the tree in binary sortKey order', () => {
  const n = (id: string, parentId: string | null, sortKey: string) => ({ id, parentId, sortKey, children: [] as never[] });
  const tree = nest([n('b', null, 'a1'), n('a', null, 'a0'), n('a2', 'a', 'b'), n('a1', 'a', 'B')]);
  expect(tree.map((x) => x.id)).toEqual(['a', 'b']);
  expect(tree[0].children.map((x: { id: string }) => x.id)).toEqual(['a1', 'a2']); // 'B' < 'b' in ascii_bin
});

it('uuidv7 is time-ordered and valid', () => {
  const a = uuidv7(1_700_000_000_000);
  const b = uuidv7(1_700_000_000_001);
  expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  expect(a < b).toBe(true);
  expect(SORT_KEY.test('a0')).toBe(true);
  expect(SORT_KEY.test('a-0')).toBe(false);
});
