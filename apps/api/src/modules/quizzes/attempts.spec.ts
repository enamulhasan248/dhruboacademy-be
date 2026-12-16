import { grade } from './attempts.service';

const q = (type: string, correct: string[], points = 2) => ({
  id: 'q', questionType: type, prompt: {}, explanation: null, mediaAssetId: null, points,
  options: ['a', 'b', 'c'].map((id) => ({ id, label: id, isCorrect: correct.includes(id) })),
});

it('grades all-or-nothing on the exact set of correct options', () => {
  expect(grade(q('SINGLE_CHOICE', ['a']), ['a'])).toEqual({ isCorrect: true, pointsAwarded: 2 });
  expect(grade(q('SINGLE_CHOICE', ['a']), ['b'])).toEqual({ isCorrect: false, pointsAwarded: 0 });
  expect(grade(q('MULTIPLE_CHOICE', ['a', 'c']), ['c', 'a', 'a'])).toEqual({ isCorrect: true, pointsAwarded: 2 });
  expect(grade(q('MULTIPLE_CHOICE', ['a', 'c']), ['a'])).toEqual({ isCorrect: false, pointsAwarded: 0 });
  expect(grade(q('MULTIPLE_CHOICE', ['a', 'c']), ['a', 'b', 'c'])).toEqual({ isCorrect: false, pointsAwarded: 0 });
  expect(grade(q('SINGLE_CHOICE', ['a']), [])).toEqual({ isCorrect: false, pointsAwarded: 0 });
});
