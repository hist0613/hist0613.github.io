// leaderboard/pivot.js 의 열 묶음 계산. 실행: node --test tests/leaderboard/
import { test } from 'node:test';
import assert from 'node:assert/strict';

await import('../../leaderboard/pivot.js');
const P = globalThis.LBPivot;

const META = {
  benchmarks: [
    { id: 'A', name: 'Bench A', metric: 'exact_match', n_items: 300, tags: { language: ['English'] },
      subtasks: [
        { id: 'a_chem', name: 'chemistry', n_items: 100, tags: { domain: ['STEM/Chemistry'] } },
        { id: 'a_law', name: 'law', n_items: 200, tags: { domain: ['Law'] } },
        { id: 'a_alt', name: 'other metric', slice: false, tags: { domain: ['STEM/Chemistry'] } },
      ] },
    { id: 'B', name: 'Bench B', metric: 'exact_match', n_items: 50, tags: { domain: ['STEM/Chemistry', 'STEM/Biology'] }, subtasks: [] },
    { id: 'T', name: 'Bench T', metric: 'chrf', n_items: 20, tags: {},
      subtasks: [
        { id: 't_enko', name: 'en→ko', n_items: 10, tags: { language_pair: ['en→ko'] } },
        { id: 't_koen', name: 'ko→en', n_items: 10, tags: { language_pair: ['ko→en'] } },
      ] },
    { id: 'I', name: 'Bench I', metric: 'acc', modality: 'image', n_items: 40, tags: { domain: ['STEM/Chemistry'] }, subtasks: [] },
  ],
};

// 공식 점수(score)는 subtask 평균과 일부러 다르게 둔다
const ROW = {
  meta: { image_input: true },
  runs: {
    A: { score: 0.7, subtasks: { a_chem: 0.9, a_law: 0.3, a_alt: 0.1 }, output_tokens: 3000, wall_seconds: 60, subtask_tokens: { a_chem: 12, a_law: 8 } },
    B: { score: 0.5, subtasks: [], output_tokens: 500, wall_seconds: 10 },
    T: { score: 0.6, subtasks: { t_enko: 0.4, t_koen: 0.8 }, output_tokens: 200, wall_seconds: 5 },
    I: { score: 0.2, subtasks: [], output_tokens: 400, wall_seconds: 8 },
  },
};
const TEXT_ROW = { meta: { image_input: false }, runs: { ...ROW.runs, I: undefined } };
const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const find = (nodes, label) => nodes.find((n) => n.label === label);
const ALL_OPEN = { has: () => true };

test('default axes reproduce benchmark ▸ subtask', () => {
  const tree = P.buildTree(P.cells(META), ['benchmark', 'subtask'], new Set());
  assert.deepEqual(tree.map((n) => n.label), ['Bench A', 'Bench B', 'Bench T', 'Bench I']);
  const a = P.buildTree(P.cells(META), ['benchmark', 'subtask'], ALL_OPEN)[0];
  assert.deepEqual(a.children.map((n) => n.label), ['chemistry', 'law', 'other metric']);
});

test('benchmark node shows official score', () => {
  const a = P.buildTree(P.cells(META), ['benchmark', 'subtask'], new Set())[0];
  close(P.nodeValue(a, ROW, 'score', {}).value, 0.7);
});

test('group is macro of visible children', () => {
  const tree = P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN);
  const stem = find(tree, 'STEM');
  // Chemistry ▸ A 는 A 의 chemistry 칸(0.9)만 담으므로 공식 점수 0.7 이 아니다
  close(P.nodeValue(find(stem.children, 'Chemistry'), ROW, 'score', {}).value, (0.9 + 0.5 + 0.2) / 3);
  // STEM 은 STEM 안 benchmark 별 점수(A 0.9, B 0.5, I 0.2)의 평균. B 가 Chemistry·Biology 둘에 있어도 한 번
  close(P.nodeValue(stem, ROW, 'score', {}).value, (0.9 + 0.5 + 0.2) / 3);
  const flat = P.buildTree(P.cells(META), ['domain'], ALL_OPEN);
  // Domain 한 줄이면 Chemistry 아래는 점수 칸 전체: a_chem 0.9, B 0.5, I 0.2
  close(P.nodeValue(find(find(flat, 'STEM').children, 'Chemistry'), ROW, 'score', {}).value, (0.9 + 0.5 + 0.2) / 3);
});

test('multi-valued cell counts once per group', () => {
  const tree = P.buildTree(P.cells(META), ['domain'], ALL_OPEN);
  const stem = find(tree, 'STEM');
  const leaves = (n) => (n.leaf ? [n.leaf.id] : n.children.flatMap(leaves));
  assert.equal(leaves(find(stem.children, 'Chemistry')).filter((id) => id === 'B').length, 1);
  assert.equal(leaves(find(stem.children, 'Biology')).filter((id) => id === 'B').length, 1);
  assert.equal(stem.children.length, 2);
});

test('leaf columns without benchmark axis', () => {
  const tree = P.buildTree(P.cells(META), ['language_pair'], ALL_OPEN);
  assert.deepEqual(find(tree, 'en→ko').children.map((n) => n.leaf && n.leaf.id), ['T::t_enko']);
  assert.equal(tree[tree.length - 1].label, '(none)');
});

test('partial marks star', () => {
  const row = { meta: { image_input: true }, runs: { ...ROW.runs, B: undefined } };
  const v = P.nodeValue(find(P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN), 'STEM').children[1], row, 'score', {});
  assert.equal(v.value, null);
  const chem = P.nodeValue(find(find(P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN), 'STEM').children, 'Chemistry'), row, 'score', {});
  assert.equal(chem.partial, true);
  assert.equal(chem.m, 2);
  assert.equal(chem.n, 3);
});

test('slice false excluded from groups', () => {
  const flat = P.buildTree(P.cells(META), ['domain'], ALL_OPEN);
  const ids = (n) => (n.leaf ? [n.leaf.id] : n.children.flatMap(ids));
  assert.ok(!ids(find(flat, 'STEM')).includes('A::a_alt'));
});

test('text-only cells: zero vs exclude', () => {
  const tree = P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN);
  const chem = find(find(tree, 'STEM').children, 'Chemistry');
  const zero = P.nodeValue(chem, TEXT_ROW, 'score', { cannot: 'zero' });
  close(zero.value, (0.9 + 0.5 + 0) / 3);
  assert.equal(zero.partial, false);
  const excl = P.nodeValue(chem, TEXT_ROW, 'score', { cannot: 'exclude' });
  close(excl.value, (0.9 + 0.5) / 2);
  assert.equal(excl.partial, false);
  const avg = P.average(TEXT_ROW, META, new Set(['A', 'I']), 'score', { cannot: 'zero' });
  close(avg.value, 0.35);
});

test('average with no checked benchmarks is null', () => {
  assert.equal(P.average(ROW, META, new Set(), 'score', {}).value, null);
  close(P.average(ROW, META, new Set(['A', 'T']), 'score', {}).value, 0.65);
});

test('time mode is benchmark only', () => {
  const tree = P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN);
  assert.equal(P.nodeValue(find(tree, 'STEM'), ROW, 'time', {}).value, null);
  const bench = P.buildTree(P.cells(META), ['benchmark', 'subtask'], new Set())[0];
  assert.equal(P.nodeValue(bench, ROW, 'time', {}).value, 60);
});

test('tokens use subtask tokens', () => {
  const a = P.buildTree(P.cells(META), ['benchmark', 'subtask'], ALL_OPEN)[0];
  assert.equal(P.nodeValue(a.children[0], ROW, 'tokens', {}).value, 12);
  close(P.nodeValue(a, ROW, 'tokens', {}).value, 10);
});

test('micro only for accuracy metrics', () => {
  const flat = P.buildTree(P.cells(META), ['domain'], ALL_OPEN);
  const chem = P.nodeValue(find(find(flat, 'STEM').children, 'Chemistry'), ROW, 'score', {});
  close(chem.micro, (0.9 * 100 + 0.5 * 50 + 0.2 * 40) / 190);
  const pair = P.nodeValue(find(P.buildTree(P.cells(META), ['language_pair'], ALL_OPEN), 'en→ko'), ROW, 'score', {});
  assert.equal(pair.micro, null);
});

test('same subtask id in two benchmarks stays apart', () => {
  const meta = { benchmarks: [
    { id: 'X', name: 'X', n_items: 1, subtasks: [{ id: 'acc_math', name: 'math', n_items: 1 }] },
    { id: 'Y', name: 'Y', n_items: 1, subtasks: [{ id: 'acc_math', name: 'math', n_items: 1 }] },
  ] };
  assert.equal(P.buildTree(P.cells(meta), ['subtask'], new Set()).length, 2);
});

test('benchmark without subtasks is not expandable', () => {
  const tree = P.buildTree(P.cells(META), ['benchmark', 'subtask'], ALL_OPEN);
  const b = find(tree, 'Bench B');
  assert.equal(b.expandable, false);
  assert.equal(find(tree, 'Bench A').expandable, true);
  assert.ok(!b.children.some((n) => n.label === '(none)'));
});

test('no empty groups when a row sits below subtask', () => {
  const tree = P.buildTree(P.cells(META), ['benchmark', 'subtask', 'domain'], ALL_OPEN);
  const empty = [];
  const walk = (n) => { if (!n.leaf && !n.children.length) empty.push(n.key); n.children.forEach(walk); };
  tree.forEach(walk);
  assert.deepEqual(empty, []);
});

test('zero fills alone do not make an average', () => {
  // 텍스트 benchmark 가 아직 하나도 안 끝난 텍스트 전용 모델: 이미지 칸 0점만으로 0.0 을 내지 않는다
  const row = { meta: { image_input: false }, runs: {} };
  assert.equal(P.average(row, META, new Set(['A', 'I']), 'score', { cannot: 'zero' }).value, null);
  // 이미지 benchmark 만 고르면 0점이 답이다
  close(P.average(row, META, new Set(['I']), 'score', { cannot: 'zero' }).value, 0);
});

test('benchmark under a group shows only its slice', () => {
  const chem = find(find(P.buildTree(P.cells(META), ['domain', 'benchmark'], ALL_OPEN), 'STEM').children, 'Chemistry');
  const a = find(chem.children, 'Bench A');
  close(P.nodeValue(a, ROW, 'score', {}).value, 0.9);
  assert.equal(P.isOfficial(a), false);
  assert.equal(P.nodeValue(a, ROW, 'time', {}).value, null);
  const whole = P.buildTree(P.cells(META), ['benchmark', 'subtask'], new Set())[0];
  assert.equal(P.isOfficial(whole), true);
});

test('domain alone averages every score cell in the group', () => {
  const stem = find(P.buildTree(P.cells(META), ['domain'], ALL_OPEN), 'STEM');
  close(P.nodeValue(stem, ROW, 'score', {}).value, (0.9 + 0.5 + 0.2) / 3);
});

test('benchmark whose subtasks all re-score stays in other layouts', () => {
  const meta = { benchmarks: [
    { id: 'F', name: 'Bench F', n_items: 10, tags: { task_type: ['Instruction following'] },
      subtasks: [{ id: 'f1', name: 'strict', slice: false }, { id: 'f2', name: 'loose', slice: false }] },
  ] };
  const row = { meta: {}, runs: { F: { score: 0.8, subtasks: { f1: 0.8, f2: 0.9 } } } };
  const t = P.buildTree(P.cells(meta), ['task_type', 'benchmark'], ALL_OPEN);
  const f = find(find(t, 'Instruction following').children, 'Bench F');
  close(P.nodeValue(f, row, 'score', {}).value, 0.8);
  // 기본 화면에서는 subtask 4칸 그대로, 따로 한 칸이 더 생기지 않는다
  const d = P.buildTree(P.cells(meta), ['benchmark', 'subtask'], ALL_OPEN)[0];
  assert.deepEqual(d.children.map((n) => n.label), ['strict', 'loose']);
});

test('micro counts a multi-valued cell once', () => {
  const meta = { benchmarks: [
    { id: 'G', name: 'G', metric: 'acc', n_items: 100, tags: { domain: ['STEM/Physics', 'STEM/Chemistry'] }, subtasks: [] },
    { id: 'H', name: 'H', metric: 'acc', n_items: 100, tags: { domain: ['STEM/Physics'] }, subtasks: [] },
  ] };
  const row = { meta: {}, runs: { G: { score: 1 }, H: { score: 0 } } };
  const stem = find(P.buildTree(P.cells(meta), ['domain'], ALL_OPEN), 'STEM');
  close(P.nodeValue(stem, row, 'score', {}).micro, 0.5);
});

test('benchesOf tells whether each benchmark is whole in the group', () => {
  // STEM 은 A 의 chemistry 칸만 담고(일부), B·I 는 통째로 담는다
  const stem = find(P.buildTree(P.cells(META), ['domain'], ALL_OPEN), 'STEM');
  const got = Object.fromEntries(P.benchesOf(stem).map((x) => [x.bench.id, x.whole]));
  assert.deepEqual(got, { A: false, B: true, I: true });
  const a = P.buildTree(P.cells(META), ['benchmark', 'subtask'], new Set())[0];
  assert.deepEqual(P.benchesOf(a).map((x) => [x.bench.id, x.whole]), [['A', true]]);
});

test('subtask group names its benchmark when no Benchmark row is above', () => {
  const top = P.buildTree(P.cells(META), ['subtask'], new Set());
  assert.ok(top.some((n) => n.label === 'Bench A · chemistry'), top.map((n) => n.label).join(','));
  const under = P.buildTree(P.cells(META), ['benchmark', 'subtask'], ALL_OPEN)[0];
  assert.equal(under.children[0].label, 'chemistry');
});

// 모델이 받을 수 없는 칸(이유와 함께)과 리더보드가 아직 돌리지 않는 칸
const META2 = { benchmarks: [
  { id: 'P', name: 'Plain', n_items: 10, subtasks: [] },
  { id: 'T', name: 'Tools', n_items: 10, settings: ['think-off'], subtasks: [] },
  { id: 'I', name: 'Image', modality: 'image', n_items: 10, subtasks: [] },
] };

test('cells a model cannot take carry the reason', () => {
  const row = { setting: 'think-off', meta: { image_input: false }, unsupported: { T: 'tool_calling' }, runs: { P: { score: 0.6 } } };
  const [p, t, i] = P.buildTree(P.cells(META2), ['benchmark'], new Set());
  assert.equal(P.nodeValue(t, row, 'score', { cannot: 'zero' }).reason, 'tool_calling');
  assert.equal(P.nodeValue(t, row, 'score', { cannot: 'zero' }).value, 0);
  assert.equal(P.nodeValue(i, row, 'score', { cannot: 'zero' }).reason, 'image_input');
  assert.equal(P.nodeValue(t, row, 'score', { cannot: 'exclude' }).excluded, true);
  close(P.average(row, META2, new Set(['P', 'T', 'I']), 'score', { cannot: 'zero' }).value, 0.2);
  close(P.average(row, META2, new Set(['P', 'T', 'I']), 'score', { cannot: 'exclude' }).value, 0.6);
  assert.equal(P.nodeValue(p, row, 'score', {}).reason, undefined);
});

test('benchmarks not run with a setting yet are left out without a star', () => {
  const row = { setting: 'think-on', meta: { image_input: true }, runs: { P: { score: 0.6 }, I: { score: 0.4 } } };
  const t = P.buildTree(P.cells(META2), ['benchmark'], new Set())[1];
  const v = P.nodeValue(t, row, 'score', { cannot: 'zero' });
  assert.equal(v.notYet, true);
  assert.equal(v.excluded, true);
  const a = P.average(row, META2, new Set(['P', 'T', 'I']), 'score', { cannot: 'zero' });
  close(a.value, 0.5);
  assert.equal(a.partial, false);
});

test('rows with under half of the checked benchmarks are ranked after the rest', () => {
  assert.equal(P.belowCoverage({ n: 1, nOf: 24 }), true);
  assert.equal(P.belowCoverage({ n: 11, nOf: 24 }), true);
  assert.equal(P.belowCoverage({ n: 12, nOf: 24 }), false);
  assert.equal(P.belowCoverage({ n: 0, nOf: 0 }), false);
});

// 표준점수(z): benchmark 마다 기준 집단(체크한 benchmark 의 절반 이상을 푼 행)의 평균·표준편차로 z 를 내고, 행마다 z 평균을 50 + 10z 로 보인다
const STD_META = {
  benchmarks: ['X', 'Y', 'Z', 'W'].map((id) => ({ id, name: id, metric: 'exact_match', n_items: 10, tags: {}, subtasks: [] })),
};
const stdRow = (key, scores) => ({ key, meta: { image_input: true }, runs: Object.fromEntries(Object.entries(scores).map(([b, s]) => [b, { score: s }])) });
const STD_ROWS = [
  stdRow('r1', { X: 0.9, Y: 0.3, Z: 0.5, W: 0.2 }),
  stdRow('r2', { X: 0.7, Y: 0.1, Z: 0.3, W: 0.4 }),
  stdRow('r3', { X: 0.5, Y: 0.2, Z: 0.4, W: 0.3 }),
  stdRow('few', { X: 0.6 }),  // 1/4 만 풀어 기준 집단에 못 든다
];
const ALL4 = new Set(['X', 'Y', 'Z', 'W']);

test('standard score uses anchor rows only and averages z over a row\'s benchmarks', () => {
  const { scores, stats } = P.standardScores(STD_ROWS, STD_ROWS, STD_META, ALL4);
  // X 기준 집단 = r1 r2 r3 (few 제외): 평균 0.7, 모표준편차 sqrt(((.2)^2+0+(.2)^2)/3)
  close(stats.get('X').mean, 0.7);
  close(stats.get('X').sd, Math.sqrt(0.08 / 3));
  // few 는 X 하나뿐: z = (0.6-0.7)/sd
  const zFew = (0.6 - 0.7) / Math.sqrt(0.08 / 3);
  close(scores.get('few').value, P.STANDARD.mean + P.STANDARD.sd * zFew);
  assert.equal(scores.get('few').m, 1);
  assert.equal(scores.get('few').n, 4);
  // 기준 집단 행들의 표준점수 평균은 scale 평균(50)이다(같은 benchmark 를 다 풀었으므로)
  const avg = ['r1', 'r2', 'r3'].reduce((a, k) => a + scores.get(k).value, 0) / 3;
  close(avg, P.STANDARD.mean);
});

test('standard score floors tiny spreads so a near-constant benchmark does not dominate', () => {
  const rows = [stdRow('a', { X: 0.50, Y: 0.9 }), stdRow('b', { X: 0.51, Y: 0.1 })];
  const { stats, scores } = P.standardScores(rows, rows, { benchmarks: STD_META.benchmarks.slice(0, 2) }, new Set(['X', 'Y']));
  close(stats.get('X').sd, P.STANDARD.minSd);
  // X 차이 0.01 은 하한 0.05 로 나눠 z=±0.1, Y 는 z=±1
  close(scores.get('a').value, P.STANDARD.mean + P.STANDARD.sd * ((-0.1 + 1) / 2));
});

test('benchmark with too few anchor rows gets no stats and is left out', () => {
  const rows = [stdRow('a', { X: 0.5, Y: 0.9 }), stdRow('b', { X: 0.7 })];
  const { stats, scores } = P.standardScores(rows, rows, { benchmarks: STD_META.benchmarks.slice(0, 2) }, new Set(['X', 'Y']));
  assert.equal(stats.has('Y'), false);
  assert.equal(scores.get('a').m, 1);
});

test('histogram bins: edges and membership agree, top value goes to the last bin', () => {
  assert.equal(P.binOf(0, 0, 1), 0);
  assert.equal(P.binOf(1, 0, 1), P.HIST_BINS - 1);
  assert.equal(P.binOf(0.5, 0, 1, 10), 5);
  const [lo, hi] = P.binEdges(3, 0, 1, 10);
  assert.ok(Math.abs(lo - 0.3) < 1e-12 && Math.abs(hi - 0.4) < 1e-12);
  assert.deepEqual(P.binEdges(9, 0, 1, 10)[1], 1);
  for (const x of [0.29999, 0.3, 0.35, 0.39999]) assert.equal(P.binOf(x, 0, 1, 10), x < 0.3 ? 2 : 3);
  assert.equal(P.binOf(null, 0, 1), -1);
  assert.equal(P.binOf(5, 5, 5), 0);
});

test('commonSet: picks the most-finished prefix that maximizes size × complete rows', () => {
  const done = (b, r) => r.has.includes(b);
  const rows = [{ has: ['a', 'b', 'c'] }, { has: ['a', 'b', 'c'] }, { has: ['a', 'b'] }, { has: ['a'] }, { has: [] }];
  // a 4행, b 3행, c 2행: a=1×4, ab=2×3, abc=3×2 → ab
  assert.deepEqual(P.commonSet(['c', 'a', 'b'], rows, done), ['a', 'b']);
  assert.deepEqual(P.commonSet(['a'], [], done), []);
  // 어느 것도 80% 를 못 넘어도 비지 않는다
  const sparse = [{ has: ['a', 'b'] }, { has: ['a', 'b'] }, { has: ['c'] }, { has: ['c'] }, { has: ['d'] }];
  assert.ok(P.commonSet(['a', 'b', 'c', 'd'], sparse, done).length > 0);
});

test('gpuHours: eval time × GPUs by GPU type, short names, runs without time left out', () => {
  const g = P.gpuHours([
    { gpu: 'NVIDIA GeForce RTX 4090', wall_seconds: 3600, n_gpus: 2 },
    { gpu: 'NVIDIA RTX PRO 6000 Blackwell Server Edition', wall_seconds: 1800 },
    { gpu: 'NVIDIA GeForce RTX 4090', wall_seconds: null },
  ]);
  assert.equal(g.runs, 2);
  assert.deepEqual(g.byGpu, [['RTX 4090', 2], ['RTX PRO 6000', 0.5]]);
  assert.equal(g.total, 2.5);
});
