// LLM leaderboard: reads data/benchmarks.json and data/results.json and renders the table.
(() => {
  'use strict';

  const $ = (s) => document.querySelector(s);
  const I18N = globalThis.LBI18N;
  const t = I18N.t;
  I18N.apply();  // index.html 문구를 저장된 언어로 바꾼다. JS 가 그리는 것은 t() 로 그린다
  const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const SIZE_BUCKETS = [
    { id: 'xs', label: '< 2B', test: (p) => p < 2 },
    { id: 's', label: '2–5B', test: (p) => p >= 2 && p < 5 },
    { id: 'm', label: '5–10B', test: (p) => p >= 5 && p < 10 },
    { id: 'l', label: '≥ 10B', test: (p) => p >= 10 },
  ];

  const state = {
    query: [],
    settings: new Set(),
    // pref: 권장 decoding 행을 보이고, 아직 권장 행이 없는 (모델, 설정)은 greedy 행(2026-11-05 전 결과)으로 대신 보인다
    // decoding 은 thinking 처럼 행을 나눈다(같은 모델·설정이라도 권장 decoding 행과 greedy 행이 따로). 기본으로 둘 다 보인다
    decodings: new Set(['rec', 'greedy']),
    sizes: new Set(SIZE_BUCKETS.map((b) => b.id)),
    mode: 'score',
    group: true,
    // 머리글 줄 구성(위에서 아래로)과 펼친 묶음. 기본은 지금까지와 같은 benchmark ▸ subtask
    axes: ['benchmark', 'subtask'],
    open: new Set(),
    // Average 에 들어갈 benchmark 와, 이미지를 못 받는 모델의 이미지 칸 처리("zero": 0점, "exclude": 평균에서 뺌)
    avgChecked: new Set(),
    cannot: 'zero',  // 모델이 받을 수 없는 benchmark: 0점으로 셈(zero) 또는 평균에서 뺌(exclude)
    openModels: new Set(),
    // 기본 정렬은 표준점수(2026-12-06 사용자: 기존 Average 는 두고 표준점수를 우선으로)
    sort: { key: 'irt', dir: -1 },
    // 점수 화면의 요약 점수 열 하나에 보일 값: irt(표준점수 IRT), std(표준점수 z), avg(평균). 머리글에서 고른다(2026-12-06, 열 셋이 너무 넓어서)
    summary: 'irt',
    costBench: '__avg',
    costAxis: 'tokens',
    // 머리글 히스토그램에서 누른 칸(2026-12-16): { col, bin, lo, hi, fit } (lo·hi 는 그 히스토그램의 눈금 끝). 그 칸의 모델만 보인다
    bin: null,
  };

  let META, RES, ROWS, MODELS, SETTING_LABEL, SETTING_ORDER, CELLS;
  const P = globalThis.LBPivot;
  let view = { cols: [], lines: [], colStats: {} };

  // ---------- data ----------
  // 모델이 받을 수 없는 이유: 칸에 쓰는 짧은 이름과 마우스를 올리면 보이는 설명
  const REASONS = {
    image_input: ['no image input', 'This model does not take images.'],
    audio_input: ['no audio input', 'This model does not take audio.'],
    tool_calling: ['no tool calling', "This model's chat template cannot render tool calls, so the tool scenarios of this benchmark cannot be built."],
    context_length: ['context too short', "This model's context window is shorter than the length this benchmark is run with."],
  };

  function buildRows() {
    MODELS = Object.fromEntries(RES.models.map((m) => [m.id, m]));
    // 평가 중인 (모델, 설정, benchmark): collect.py 가 서버 대기열에서 읽어 둔 것. 결과가 아직 없는 모델도 행으로 보인다
    view.inProgress = new Map((RES.in_progress || []).map((x) => [`${x.model}|${x.setting}|${x.benchmark}`, x.state]));
    SETTING_LABEL = Object.fromEntries(META.settings.map((s) => [s.id, s.label]));
    // 배지와 칸은 짧은 값(off, on, low ...)만, 문장 안에서는 'thinking off' 처럼 쓴다
    SETTING_ORDER = Object.fromEntries(META.settings.map((s, i) => [s.id, i]));
    // 행 = (모델, 설정, decoding). 설정 이름 앞의 greedy- 는 2026-11-05 전 결과(greedy ablation)이고, 나머지는 모델 권장 decoding 이다.
    // row.setting 은 greedy- 를 뗀 설정(off, on ...), row.raw 는 데이터에 적힌 그대로다(대기열 표시는 raw 로 맞춘다)
    const byKey = new Map();
    const rowFor = (x) => {
      const key = `${x.model}|${x.setting}`;
      if (!byKey.has(key)) {
        const greedy = x.setting.startsWith('greedy-');
        byKey.set(key, { key, model: x.model, raw: x.setting, setting: greedy ? x.setting.slice(7) : x.setting, greedy,
          meta: MODELS[x.model] || { id: x.model }, runs: {} });
      }
      return byKey.get(key);
    };
    for (const r of RES.runs) rowFor(r).runs[r.benchmark] = r;
    for (const x of RES.in_progress || []) rowFor(x);
    // 평가 쪽이 run 마다 남긴 "모델이 받을 수 없음" 이유(tool_calling, context_length 등). 이 칸만 있는 모델도 행으로 보인다.
    // 모델 한계라 decoding 과 관계없으므로, 같은 모델·설정의 다른 decoding 행에도 같이 표시한다
    const limits = [];
    for (const x of RES.unsupported || []) {
      rowFor(x);
      limits.push(x);
    }
    for (const x of limits) {
      const base = x.setting.replace(/^greedy-/, '');
      for (const row of byKey.values()) {
        if (row.model !== x.model || row.setting !== base) continue;
        (row.unsupported ||= {})[x.benchmark] = x.reason;
        (row.unsupportedDetail ||= {})[x.benchmark] = x.detail || '';
      }
    }
    ROWS = [...byKey.values()];
    // one color per model, stable across filters
    const ids = [...new Set(ROWS.map((r) => r.model))].sort();
    view.colorIdx = Object.fromEntries(ids.map((m, i) => [m, i]));
    view.color = Object.fromEntries(ids.map((m, i) => [m, PALETTE[i % PALETTE.length]]));
  }

  // 보이는 열: 접힌 묶음은 한 칸, 펼친 묶음은 자기 요약 칸 + 자식들, leaf 는 점수 칸 하나
  const firstLeaf = (node) => (node.leaf ? node.leaf : firstLeaf(node.children[0]));
  function columns() {
    view.tree = P.buildTree(CELLS, state.axes, state.open);
    const cols = [];
    const walk = (node, path) => {
      const p = [...path, node];
      // benchmark 칸(묶음이든 leaf 든)은 그 benchmark 의 run 을 가리킨다. 다른 묶음은 bench 가 없다
      const bench = node.axis === 'benchmark' || (node.leaf && !node.leaf.sub) ? firstLeaf(node).bench : node.leaf ? node.leaf.bench : null;
      if (node.open && node.children.length) {
        cols.push({ id: `${node.key}#sum`, node, path: p, kind: 'sum', bench });
        node.children.forEach((c) => walk(c, p));
      } else cols.push({ id: node.key, node, path: p, kind: node.leaf ? 'leaf' : 'node', bench, sub: node.leaf?.sub || null });
    };
    view.tree.forEach((n) => walk(n, []));
    return cols;
  }

  const cellResult = (row, col) => P.nodeValue(col.node, row, state.mode, { cannot: state.cannot });
  const cellValue = (row, col) => cellResult(row, col).value ?? null;

  // ---------- filtering ----------
  function parseQuery(text) {
    const pats = [];
    for (let raw of text.split(',')) {
      raw = raw.trim();
      if (!raw) continue;
      const neg = raw.startsWith('!');
      if (neg) raw = raw.slice(1).trim();
      if (!raw) continue;
      let re;
      const m = raw.match(/^\/(.*)\/([a-z]*)$/);
      if (m) re = new RegExp(m[1], m[2].includes('i') ? m[2] : m[2] + 'i');
      else if (/[*?]/.test(raw)) re = new RegExp('^' + raw.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.') + '$', 'i');
      else re = new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      pats.push({ neg, re });
    }
    return pats;
  }

  function matches(row) {
    if (!state.settings.has(row.setting)) return false;
    if (!state.decodings.has(row.greedy ? 'greedy' : 'rec')) return false;
    const p = row.meta.params_b;
    if (p != null && !SIZE_BUCKETS.some((b) => state.sizes.has(b.id) && b.test(p))) return false;
    const pos = state.query.filter((q) => !q.neg);
    const id = row.model;
    if (pos.length && !pos.some((q) => q.re.test(id))) return false;
    if (state.query.some((q) => q.neg && q.re.test(id))) return false;
    return true;
  }

  // ---------- stats ----------

  // 좁은 화면(휴대폰)에서는 점수 칸이 보이도록 Avg rank 열을 그리지 않는다
  const NARROW = matchMedia('(max-width: 720px)');
  const showRank = () => state.mode === 'score' && !NARROW.matches;
  // 표준점수 열은 점수 화면에서만 보인다
  const showStd = () => state.mode === 'score';
  const summaryKey = () => (state.mode === 'score' ? state.summary : 'avg');
  const summaryCols = () => 1 + (showRank() ? 1 : 0);

  // Average 에 넣기로 체크한 benchmark
  const checkedBenchmarks = () => META.benchmarks.filter((b) => state.avgChecked.has(b.id));
  // 순위·Average 계산에 쓰는 benchmark 값(이미지 못 받는 모델은 state.cannot 를 따른다)
  const benchScore = (r, b) => {
    const v = P.average(r, { benchmarks: [b] }, new Set([b.id]), 'score', { cannot: state.cannot });
    return v.n ? v.value : undefined;  // undefined = 평균에서 뺀 칸
  };

  function rowSummary(rows) {
    const main = checkedBenchmarks().map((b) => ({ id: b.id, bench: b, kind: 'main' }));
    // rank of each row per benchmark (1 = best score). When settings are grouped, a row is ranked
    // against the other models' best setting, so ranks run from 1 to the number of models.
    const ranks = new Map(rows.map((r) => [r.key, []]));
    // 실제 결과가 하나도 없는 행(이미지 칸 0점 채움뿐인 행)은 순위에 넣지 않는다
    const real = rows.filter((r) => main.some((c) => r.runs[c.id]?.score != null));
    for (const c of main) {
      const scored = real.filter((r) => benchScore(r, c.bench) != null);
      if (state.group) {
        const best = new Map();
        for (const r of scored) best.set(r.model, Math.max(best.get(r.model) ?? -Infinity, benchScore(r, c.bench)));
        for (const r of scored) {
          const v = benchScore(r, c.bench);
          let rank = 1;
          for (const [m, b] of best) if (m !== r.model && b > v) rank++;
          ranks.get(r.key).push(rank);
        }
      } else {
        scored.sort((a, b) => benchScore(b, c.bench) - benchScore(a, c.bench)).forEach((r, i) => ranks.get(r.key).push(i + 1));
      }
    }
    for (const r of rows) {
      const secs = main.map((c) => r.runs[c.id]?.wall_seconds).filter((v) => v != null);
      // Average: 체크한 benchmark 공식 점수의 macro. m 개만 결과가 있으면 * (n 은 평균에서 뺀 칸을 빼고 센다)
      const a = P.average(r, META, state.avgChecked, 'score', { cannot: state.cannot });
      r.avg = a.value;
      r.n = a.m;
      r.nOf = a.n;
      const rk = ranks.get(r.key);
      r.avgRank = rk.length ? rk.reduce((a, b) => a + b, 0) / rk.length : null;
      r.total = secs.length ? secs.reduce((a, b) => a + b, 0) : null;
      // output tokens per item over the generative benchmarks
      const gen = main.filter((c) => r.runs[c.id]?.output_tokens);
      r.tokens = gen.length ? gen.reduce((a, c) => a + r.runs[c.id].output_tokens, 0) / gen.reduce((a, c) => a + c.bench.n_items, 0) : null;
    }
    // 표준점수: 기준 집단은 검색·필터와 상관없이 전체 행에서 고른다(보이는 행이 바뀌어도 값이 그대로이게)
    const st = P.standardScores(rows, ROWS, META, state.avgChecked, { cannot: state.cannot });
    view.stdStats = st.stats;
    // 표준점수 (IRT): 평가 쪽에서 문항 단위 2PL 로 추정해 둔 값(results.json 의 irt). 체크한 benchmark 와 상관없이 전체 benchmark 기준이다.
    // 이미지를 못 받는 모델의 이미지 칸은 Average 와 같은 선택(state.cannot)을 따른다: zero 는 그 문항을 모두 틀린 것으로 넣은 값, exclude 는 빈칸으로 둔 값
    const ex = state.cannot === 'exclude';
    for (const r of rows) {
      const x = RES.irt?.rows?.[r.key];
      r.irt = x ? (ex ? x.score_exclude : x.score) : null;
      r.irtTheta = x ? (ex ? x.theta_exclude : x.theta) : null;
      r.irtN = x ? (ex ? x.n_exclude : x.n) : 0;
    }
    for (const r of rows) {
      const s = st.scores.get(r.key);
      r.std = s.value;
      r.stdM = s.m;
      r.stdN = s.n;
    }
  }

  const summaryValue = (r) => (state.mode === 'time' ? r.total : state.mode === 'tokens' ? r.tokens : r.avg);

  function sortValue(row) {
    const k = state.sort.key;
    if (k === 'avg') return summaryValue(row);
    if (k === 'std') return row.std;
    if (k === 'irt') return row.irt;
    if (k === 'rank') return row.avgRank;
    if (k === 'params') return row.meta.params_b ?? null;
    if (k === 'model') return row.model.toLowerCase();
    const col = view.cols.find((c) => c.id === k);
    return col ? cellValue(row, col) : null;
  }

  function compare(a, b) {
    const va = sortValue(a), vb = sortValue(b);
    if (va == null && vb == null) return 0;
    if (va == null) return 1;
    if (vb == null) return -1;
    if (((state.sort.key === 'avg' || state.sort.key === 'std' || state.sort.key === 'irt') && state.mode === 'score') || state.sort.key === 'rank') {
      // 표준점수 (IRT) 는 추정에 들어간 benchmark 수로 본다(이미지 칸을 빈칸으로 둘 때는 그 칸이 빠진다)
      const below = (r) => (state.sort.key === 'irt' ? r.irtN / META.benchmarks.length < P.STANDARD.anchorCoverage : P.belowCoverage(r));
      const la = below(a), lb = below(b);
      if (la !== lb) return la ? 1 : -1;
    }
    if (typeof va === 'string') return state.sort.dir * va.localeCompare(vb);
    return state.sort.dir * (va - vb);
  }

  function describe(values) {
    const v = values.filter((x) => x.value != null).sort((a, b) => a.value - b.value);
    if (!v.length) return null;
    const n = v.length;
    const nums = v.map((x) => x.value);
    const mean = nums.reduce((a, b) => a + b, 0) / n;
    const median = n % 2 ? nums[(n - 1) / 2] : (nums[n / 2 - 1] + nums[n / 2]) / 2;
    const sd = Math.sqrt(nums.reduce((a, b) => a + (b - mean) ** 2, 0) / n);
    return { n, mean, median, sd, min: v[0], max: v[n - 1], nums };
  }

  // ---------- formatting ----------
  const fmtScore = (v) => (v == null ? '–' : (v * 100).toFixed(1));
  const fmtStd = (v) => (v == null ? '–' : v.toFixed(1));
  function fmtTime(s) {
    if (s == null) return '–';
    if (s < 60) return `${Math.round(s)}s`;
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  }
  function fmtTokens(v) {
    if (v == null) return '–';
    if (v >= 10000) return Math.round(v / 1000) + 'k';
    if (v >= 1000) return (v / 1000).toFixed(1) + 'k';
    return String(Math.round(v));
  }
  const fmt = (v) => (state.mode === 'time' ? fmtTime(v) : state.mode === 'tokens' ? fmtTokens(v) : fmtScore(v));
  const MODE_RGB = { score: '37,99,235', time: '217,119,6', tokens: '13,148,136' };
  const MODE_HEX = { score: '#2563eb', time: '#d97706', tokens: '#0d9488' };
  // bf16 이 기본이라 표시하지 않고, 양자화 checkpoint 만 FP8 같은 표시를 붙인다
  const precLabel = (m) => (m.precision && m.precision !== 'bf16' ? m.precision.toUpperCase() : '');
  // benchmark 언어. 국기는 Windows 가 이모지로 그리지 못해 Twemoji SVG(flags/)를 쓰고, 언어 이름은 tooltip 과 대체 텍스트에 둔다
  const LANGS = { en: { name: 'English', flag: 'us' }, ko: { name: 'Korean', flag: 'kr' } };
  const langBadge = (code) => {
    const l = LANGS[code];
    if (!l) return `<span class="lang">${esc(code)}</span>`;
    return `<span class="lang" title="${t(l.name)}"><img src="/leaderboard/flags/${l.flag}.svg" alt="${t(l.name)}" width="16" height="16">${esc(code.toUpperCase())}</span>`;
  };
  const imageBadge = (b) => (b.modality === 'image' ? `<span class="modality" title="${esc(t('Questions come with images. Only models that take images are evaluated.'))}">${esc(t('image'))}</span>` : '');
  const fmtParams = (p) => (p == null ? '–' : p < 10 ? p.toFixed(1) + 'B' : Math.round(p) + 'B');

  // eval time and tokens span orders of magnitude, so they are colored on a log scale
  const scale = (v) => (state.mode !== 'score' ? Math.log10(Math.max(v, 1)) : v);

  function heat(v, st) {
    if (v == null || !st || st.max.value === st.min.value) return '';
    const t = (scale(v) - scale(st.min.value)) / (scale(st.max.value) - scale(st.min.value));
    const rgb = MODE_RGB[state.mode];
    return `background-color: rgba(${rgb},${(0.04 + 0.4 * t).toFixed(3)})`;
  }

  // fit: 점수(0~1)가 아닌 값(표준점수)은 보이는 행의 최솟값~최댓값을 범위로 그린다
  // 칸에 마우스를 올리면 그 막대가 밝아지고 구간과 모델 수가 뜬다. 누르면 그 구간의 모델만 보인다(2026-12-16, Hugging Face 데이터셋 뷰어처럼)
  function histRange(st, fit) {
    const lo = state.mode !== 'score' || fit ? scale(st.min.value) : 0;
    const hi = state.mode !== 'score' || fit ? Math.max(scale(st.max.value), lo + 1e-9) : 1;
    return [lo, hi];
  }
  function histogram(st, fit = false, col = '') {
    if (!st) return '<svg width="70" height="16"></svg>';
    const bins = P.HIST_BINS;
    const [lo, hi] = state.bin?.col === col ? [state.bin.lo, state.bin.hi] : histRange(st, fit);
    const counts = new Array(bins).fill(0);
    for (const x of st.nums) counts[P.binOf(scale(x), lo, hi, bins)]++;
    const top = Math.max(...counts);
    const w = 70 / bins;
    const color = MODE_HEX[state.mode];
    const picked = state.bin?.col === col ? state.bin.bin : -1;
    const bars = counts.map((c, i) => {
      const h = c ? Math.max(2, (c / top) * 15) : 0;
      const x = (i * w).toFixed(2);
      return `<g class="hbin${i === picked ? ' on' : ''}" data-bin="${i}" data-n="${c}"><rect class="hhit" x="${x}" y="0" width="${w.toFixed(2)}" height="16"/>` +
        `<rect class="hbar" x="${(i * w + 0.5).toFixed(2)}" y="${(16 - h).toFixed(2)}" width="${(w - 1).toFixed(2)}" height="${h.toFixed(2)}" fill="${color}"/></g>`;
    }).join('');
    return `<svg class="hist" width="70" height="16" data-hist="${esc(col)}" data-lo="${lo}" data-hi="${hi}" data-fit="${fit ? 1 : 0}"><line x1="0" y1="15.5" x2="70" y2="15.5" stroke="#e5e7eb"/>${bars}</svg>`;
  }
  // 히스토그램 눈금(점수는 0~1, 시간·token 은 log10) 값을 화면 글자로
  function fmtEdge(x, fit) {
    if (fit) return fmtStd(x);
    if (state.mode !== 'score') return fmt(10 ** x);
    return fmtScore(x);
  }
  // 열의 값(머리글 히스토그램과 같은 값)
  function colValue(r, id) {
    if (id === '__irt') return r.irt;
    if (id === '__std') return r.std;
    if (id === '__avg') return summaryValue(r);
    const c = view.cols.find((x) => x.id === id);
    return c ? cellValue(r, c) : null;
  }
  function inPickedBin(r) {
    const b = state.bin;
    const v = colValue(r, b.col);
    return v != null && P.binOf(scale(v), b.lo, b.hi) === b.bin;
  }

  // ---------- render ----------
  function render() {
    view.cols = columns();
    // 줄 구성을 바꿔 정렬하던 열이 없어지면 Average 순으로 돌아간다
    if (!['avg', 'std', 'irt', 'rank', 'params', 'model'].includes(state.sort.key) && !view.cols.some((c) => c.id === state.sort.key)) state.sort = { key: summaryKey(), dir: state.mode === 'score' ? -1 : 1 };
    // 요약 열은 하나만 보이므로, 보이지 않는 요약 값으로 정렬하던 것은 보이는 값으로 바꾼다
    if (['avg', 'std', 'irt'].includes(state.sort.key) && state.sort.key !== summaryKey()) state.sort = { key: summaryKey(), dir: state.mode === 'score' ? -1 : 1 };
    const rows = ROWS.filter(matches);
    rowSummary(rows);

    // group variants of the same model
    const lines = [];
    if (state.group) {
      const groups = new Map();
      for (const r of rows) {
        if (!groups.has(r.model)) groups.set(r.model, []);
        groups.get(r.model).push(r);
      }
      const list = [...groups.values()].map((g) => g.sort(compare));
      list.sort((a, b) => compare(a[0], b[0]));
      list.forEach((g, i) => {
        lines.push({ row: g[0], rank: i + 1, parent: true, nVariants: g.length - 1 });
        if (state.openModels.has(g[0].model)) for (const c of g.slice(1)) lines.push({ row: c, child: true });
      });
    } else {
      rows.sort(compare).forEach((r, i) => lines.push({ row: r, rank: i + 1 }));
    }
    // 고른 칸이 지금 화면에 없는 열이면(요약 값·화면 종류를 바꿈) 거르기를 푼다
    if (state.bin && !['__irt', '__std', '__avg'].includes(state.bin.col) && !view.cols.some((c) => c.id === state.bin.col)) state.bin = null;
    if (state.bin && ['__irt', '__std', '__avg'].includes(state.bin.col) && state.bin.col !== '__' + summaryKey()) state.bin = null;
    view.lines = lines;

    // per-column stats over the rows that are visible (히스토그램 칸으로 거르기 전: 머리글 히스토그램은 전체 분포를 그대로 보인다)
    const shown = lines.map((l) => l.row);
    view.colStats = {};
    for (const c of view.cols) view.colStats[c.id] = describe(shown.map((r) => ({ value: cellValue(r, c), row: r })));
    view.colStats.__avg = describe(shown.map((r) => ({ value: summaryValue(r), row: r })));
    view.colStats.__irt = describe(shown.map((r) => ({ value: r.irt, row: r })));
    view.colStats.__std = describe(shown.map((r) => ({ value: r.std, row: r })));
    view.colStats.__rank = describe(shown.map((r) => ({ value: r.avgRank, row: r })));

    if (state.bin) {
      // 고른 칸에 드는 줄만 남긴다. 묶음을 펼친 아래 줄은 위 줄을 따른다
      let keep = false;
      view.lines = lines.filter((l) => (l.child ? keep : (keep = inPickedBin(l.row))));
    }
    $('#table').innerHTML = renderHead() + renderBody();
    const vis = view.lines.map((l) => l.row);
    const countText = t('{m} models, {r} rows shown', { m: new Set(vis.map((r) => r.model)).size, r: vis.length }) +
      (state.group ? t(' (settings grouped under each model; the top row is the best setting by the current sort)') : '');
    const binChip = state.bin ? (() => {
      const [a, b] = P.binEdges(state.bin.bin, state.bin.lo, state.bin.hi);
      return ` <button type="button" class="bin-chip" data-bin-clear title="${esc(t('Show all rows again'))}">${esc(colById(state.bin.col).label)}: ${esc(fmtEdge(a, state.bin.fit))} – ${esc(fmtEdge(b, state.bin.fit))} ✕</button>`;
    })() : '';
    $('#count').innerHTML = esc(countText) + binChip;
    placeFrozen();
    syncTopbar();
    updateNav();
    renderCost(rows);
    showAvgPanel();
  }

  // ---------- score vs. cost ----------
  const PALETTE = ['#2563eb', '#dc2626', '#16a34a', '#d97706', '#7c3aed', '#db2777', '#0891b2', '#65a30d', '#475569', '#92400e', '#1e3a8a', '#c026d3'];
  const SETTING_SHORT = { 'think-off': 'off', 'think-on': 'on', 'think-low': 'low', 'think-medium': 'medium', 'think-high': 'high' };
  const COST_AXES = {
    tokens: { label: 'Output tokens per item', fmt: (v) => fmtTokens(v) },
    time: { label: 'Eval time', fmt: (v) => fmtTime(v) },
    memory: { label: 'Minimum GPU memory (GiB)', fmt: (v) => (v < 10 ? v.toFixed(1) : Math.round(v)) + ' GiB' },
    params: { label: 'Parameters', fmt: (v) => fmtParams(v) },
  };
  const costLabel = (axis) => t(COST_AXES[axis].label);
  const quantile = (s, q) => {
    const i = (s.length - 1) * q, lo = Math.floor(i), hi = Math.ceil(i);
    return s[lo] + (s[hi] - s[lo]) * (i - lo);
  };
  const median = (a) => (a.length ? quantile([...a].sort((x, y) => x - y), 0.5) : null);

  // score and cost of one row for the chosen benchmark; the average only counts rows evaluated on every benchmark
  // Average 에 쓸 benchmark: 모든 점을 같은 benchmark 로 비교할 묶음(P.commonSet). benchmark 가 계속 늘어나므로 "전부 끝낸 행만"은 쓰지 않는다
  function avgBenchmarks(rows) {
    return P.commonSet(checkedBenchmarks(), rows, (b, r) => r.runs[b.id]?.score != null);
  }

  // 차트에 고를 수 있는 칸: 지금 표에 보이는 묶음·benchmark·subtask 칸. 이름은 위 묶음부터 ▸ 로 잇는다
  function costOptions() {
    const out = [];
    const walk = (node, path) => {
      const p = [...path, node.label];
      out.push({ id: node.key, node, label: p.join(' ▸ ') });
      if (node.open) node.children.forEach((c) => walk(c, p));
    };
    view.tree.forEach((n) => walk(n, []));
    return out;
  }

  // 묶음 칸을 고르면 Average 처럼 바로 아래 칸 중 공통으로 비교할 묶음(P.commonSet)만 쓴다. 칸 하나(benchmark·subtask)면 그 칸 그대로다
  function costParts(node, rows) {
    if (node.leaf || P.isOfficial(node)) return { parts: [node], all: 1 };
    const kids = node.calc || node.children;
    const opts = { cannot: state.cannot };
    // 이미지를 못 받는 모델의 0점 채움은 끝낸 것으로 세지 않는다
    const done = (k, r) => { const v = P.nodeValue(k, r, 'score', opts); return v.value != null && !v.partial && !v.cannot; };
    return { parts: P.commonSet(kids, rows, done), all: kids.length };
  }

  // 고른 칸들의 점수 평균과 비용. 칸을 하나라도 못 끝낸 행은 뺀다
  function nodeCostPoint(r, parts, axis) {
    if (!parts.length) return null;
    const opts = { cannot: state.cannot };
    const mean = (mode) => {
      const vs = parts.map((k) => P.nodeValue(k, r, mode, opts));
      return vs.some((v) => v.value == null || v.partial) ? null : vs.reduce((a, v) => a + v.value, 0) / vs.length;
    };
    // 0점 채움만으로 된 점은 찍지 않는다
    if (parts.every((k) => P.nodeValue(k, r, 'score', opts).cannot)) return null;
    const y = mean('score');
    if (y == null) return null;
    const bs = [...new Map(parts.flatMap((k) => P.benchesOf(k)).map((x) => [x.bench.id, { ...x, run: r.runs[x.bench.id] }])).values()];
    let x = null;
    if (axis === 'params') x = r.meta.params_b ?? null;
    else if (axis === 'tokens') x = mean('tokens');
    // 시간은 benchmark 단위로만 재서, benchmark 를 일부만 담은 칸은 시간이 없다
    else if (axis === 'time') x = bs.every((b) => b.whole && b.run?.wall_seconds) ? bs.reduce((a, b) => a + b.run.wall_seconds, 0) : null;
    else if (axis === 'memory') x = bs.every((b) => b.run?.min_memory_gib) ? Math.max(...bs.map((b) => b.run.min_memory_gib)) : null;
    return { r, x, y };
  }

  function costPoint(r, benchId, axis) {
    if (benchId !== '__avg') {
      const p = nodeCostPoint(r, view.costParts.parts, axis);
      return !p || p.x == null || !isFinite(p.x) || p.x <= 0 ? null : p;
    }
    const set = view.avgSet;
    const runs = set.map((b) => r.runs[b.id]);
    if (!runs.length || runs.some((x) => !x || x.score == null)) return null;
    const y = runs.reduce((a, b) => a + b.score, 0) / runs.length;
    let x = null;
    if (axis === 'params') x = r.meta.params_b ?? null;
    else if (axis === 'time') x = runs.reduce((a, b) => a + (b.wall_seconds ?? NaN), 0);
    else if (axis === 'memory') x = Math.max(...runs.map((b) => b.min_memory_gib ?? NaN));
    else {
      const gen = runs.filter((b) => b.output_tokens);
      const items = gen.reduce((a, b) => a + META.benchmarks.find((m) => m.id === b.benchmark).n_items, 0);
      x = gen.length ? gen.reduce((a, b) => a + b.output_tokens, 0) / items : null;
    }
    return y == null || x == null || !isFinite(x) || x <= 0 ? null : { r, x, y };
  }

  function logTicks(lo, hi, axis) {
    if (axis === 'time') {
      const t = [10, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 18000, 36000, 72000, 180000].filter((v) => v >= lo && v <= hi);
      return t.length > 8 ? t.filter((_, i) => i % 2 === 0) : t;
    }
    const out = [];
    for (let e = Math.floor(Math.log10(lo)); e <= Math.ceil(Math.log10(hi)); e++) {
      for (const m of [1, 2, 5]) { const v = m * 10 ** e; if (v >= lo && v <= hi) out.push(v); }
    }
    return out.length > 9 ? out.filter((v) => /^1/.test(v.toExponential())) : out;
  }

  function renderCost(rows) {
    const opts = costOptions();
    view.costNodes = new Map(opts.map((o) => [o.id, o]));
    if (state.costBench !== '__avg' && !view.costNodes.has(state.costBench)) state.costBench = '__avg';
    const cb = $('#cost-bench');
    // 표의 Average 설정과 줄 구성을 따른다는 것이 목록에서 보이게 한다
    const html = `<option value="__avg">${esc(t('Average of the {n} checked benchmarks', { n: state.avgChecked.size }))}</option>`
      + `<optgroup label="${esc(t('Columns of the table ({axes})', { axes: state.axes.map(axisLabel).join(' ▸ ') }))}">`
      + opts.map((o) => `<option value="${esc(o.id)}">${esc(o.label)}</option>`).join('') + '</optgroup>';
    if (cb.dataset.html !== html) { cb.innerHTML = html; cb.dataset.html = html; }
    cb.value = state.costBench;
    const benchId = state.costBench, axis = state.costAxis;
    view.costParts = benchId === '__avg' ? null : costParts(view.costNodes.get(benchId).node, rows);
    const box = $('#cost-chart');
    view.avgSet = avgBenchmarks(rows);
    const pts = rows.map((r) => costPoint(r, benchId, axis)).filter(Boolean);
    const note = [];
    let lead = '';
    if (benchId === '__avg') {
      lead = t('Plotted: the average of {a} of the {n} benchmarks checked for Average in the table ({list}).', { a: view.avgSet.length, n: state.avgChecked.size, list: view.avgSet.map((b) => b.name).join(', ') });
      note.push(t("The table's Average uses every checked benchmark and marks missing ones with *. Here every point is compared on the same benchmarks: adding benchmarks from the most finished down, the set that maximizes (benchmarks × rows that have all of them) is used, and only those rows are plotted."));
    }
    if (benchId !== '__avg') {
      const o = view.costNodes.get(benchId);
      const bs = P.benchesOf(o.node);
      const single = bs.length === 1 && bs[0].whole && (o.node.axis === 'benchmark' || (o.node.leaf && !o.node.leaf.sub));
      if (single) { lead = t('Plotted: {label}, the same column as in the table.', { label: o.label }); note.push(t('{desc} Score: {metric}.', { desc: I18N.field(bs[0].bench, 'description'), metric: I18N.field(bs[0].bench, 'metric_label') })); }
      else {
        const cp = view.costParts;
        lead = t('Plotted: {label} from the table, the macro average of {p} of its {all} columns ({list}{more}).', { label: o.label, p: cp.parts.length, all: cp.all,
          list: cp.parts.slice(0, 8).map((k) => k.label).join(', '), more: cp.parts.length > 8 ? t(' and {n} more', { n: cp.parts.length - 8 }) : '' });
        note.push(t('As with Average, the columns are chosen to maximize (columns × rows that have all of them), and only those rows are plotted.'));
      }
      if (axis === 'time' && bs.some((b) => !b.whole)) note.push(t('Eval time is measured per whole benchmark, so this group, which holds only part of a benchmark, has no eval time.'));
      if (axis === 'tokens' && !single) note.push(t('Tokens are generated tokens per item, averaged the same way.'));
    }
    if (axis === 'time') note.push(t('Eval time depends on the GPU (RTX 4090 or RTX 5090) that ran it.'));
    if (axis === 'memory') note.push(t('Weights plus the KV cache of one 8,192-token request, as allocated by vLLM. vLLM reserves most of the card up front, so the peak reading of the GPU is not informative.'));
    if (axis === 'tokens' && benchId === '__avg') note.push(t('Tokens are generated tokens per item over those benchmarks.'));
    $('#cost-note').innerHTML = `<b>${esc(lead)}</b> ${esc(note.join(' '))}`;
    renderSettingTable(rows, benchId, axis);
    if (!pts.length) {
      const b = META.benchmarks.find((m) => m.id === benchId);
      box.innerHTML = `<p class="lb-empty">${axis === 'tokens' && b && /log-likelihood/i.test(b.metric_label)
        ? esc(t('{name} is scored by log-likelihood, so it generates no tokens. Pick another cost axis.', { name: b.name }))
        : esc(t('No rows with both a score and this cost in the current view.'))}</p>`;
      return;
    }

    const W = Math.max(320, box.clientWidth), H = W < 640 ? 340 : 460;
    const L = 46, R = 18, T = 14, B = 44;
    let x0 = Math.min(...pts.map((p) => p.x)), x1 = Math.max(...pts.map((p) => p.x));
    x0 /= 1.35; x1 *= 1.35;
    let y0 = Math.floor((Math.min(...pts.map((p) => p.y)) * 100 - 2) / 5) * 5, y1 = Math.ceil((Math.max(...pts.map((p) => p.y)) * 100 + 2) / 5) * 5;
    const sx = (v) => L + ((Math.log10(v) - Math.log10(x0)) / (Math.log10(x1) - Math.log10(x0))) * (W - L - R);
    const sy = (v) => T + (1 - (v * 100 - y0) / (y1 - y0)) * (H - T - B);

    let svg = '';
    for (let t = y0; t <= y1; t += y1 - y0 > 40 ? 10 : 5) {
      const y = sy(t / 100);
      svg += `<line x1="${L}" x2="${W - R}" y1="${y}" y2="${y}" class="grid"/><text x="${L - 6}" y="${y + 4}" class="tick" text-anchor="end">${t}</text>`;
    }
    for (const t of logTicks(x0, x1, axis)) {
      const x = sx(t);
      svg += `<line x1="${x}" x2="${x}" y1="${T}" y2="${H - B}" class="grid"/><text x="${x}" y="${H - B + 16}" class="tick" text-anchor="middle">${esc(COST_AXES[axis].fmt(t))}</text>`;
    }
    svg += `<text x="${(L + W - R) / 2}" y="${H - 6}" class="axis" text-anchor="middle">${esc(t('{label} (log scale) →', { label: costLabel(axis) }))}</text>`;
    svg += `<text transform="translate(12 ${(T + H - B) / 2}) rotate(-90)" class="axis" text-anchor="middle">${esc(t(benchId === '__avg' ? 'Average score' : 'Score'))} →</text>`;

    // Pareto front: points that no cheaper point beats
    const sorted = [...pts].sort((a, b) => a.x - b.x || b.y - a.y);
    const front = [];
    for (const p of sorted) if (!front.length || p.y > front[front.length - 1].y) front.push(p);
    const pareto = new Set(front);
    if (front.length > 1) svg += `<polyline class="pareto" points="${front.map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ')}"/>`;

    const byModel = new Map();
    for (const p of pts) {
      if (!byModel.has(p.r.model)) byModel.set(p.r.model, []);
      byModel.get(p.r.model).push(p);
    }
    for (const [model, ps] of byModel) {
      ps.sort((a, b) => SETTING_ORDER[a.r.setting] - SETTING_ORDER[b.r.setting]);
      if (ps.length > 1) svg += `<polyline data-mi="${view.colorIdx[model]}" class="mline" stroke="${view.color[model]}" points="${ps.map((p) => `${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`).join(' ')}"/>`;
    }
    for (const p of pts) {
      const c = view.color[p.r.model];
      const off = p.r.setting === 'think-off';
      svg += `<circle data-mi="${view.colorIdx[p.r.model]}" cx="${sx(p.x).toFixed(1)}" cy="${sy(p.y).toFixed(1)}" r="${pareto.has(p) ? 5.5 : 4.5}" fill="${off ? '#fff' : c}" stroke="${c}" stroke-width="${off ? 2 : 1}"/>`;
    }

    // labels "Model (setting)", placed greedily where they do not overlap points or other labels
    const boxes = pts.map((p) => [sx(p.x) - 5, sy(p.y) - 5, sx(p.x) + 5, sy(p.y) + 5]);
    const hit = (b) => boxes.some((o) => b[0] < o[2] && b[2] > o[0] && b[1] < o[3] && b[3] > o[1]) || b[0] < L || b[2] > W - R || b[1] < T || b[3] > H - B;
    const order = [...pts].sort((a, b) => (pareto.has(b) - pareto.has(a)) || b.y - a.y);
    for (const p of order) {
      const name = p.r.model.split('/').pop() + (precLabel(p.r.meta) && !/fp8/i.test(p.r.model) ? ` ${precLabel(p.r.meta)}` : '');
      const text = byModel.get(p.r.model).length > 1 || p.r.setting !== 'think-off' ? `${name} (${SETTING_SHORT[p.r.setting] || p.r.setting})` : name;
      const w = text.length * 6.1, h = 12, x = sx(p.x), y = sy(p.y);
      for (const [bx, by, anchor] of [[x + 8, y - 6, 'start'], [x - 8 - w, y - 6, 'end'], [x - w / 2, y - 20, 'middle'], [x - w / 2, y + 8, 'middle']]) {
        const b = [bx, by, bx + w, by + h];
        if (hit(b)) continue;
        boxes.push(b);
        const tx = anchor === 'start' ? bx : anchor === 'end' ? bx + w : bx + w / 2;
        svg += `<text data-mi="${view.colorIdx[p.r.model]}" class="plabel" x="${tx.toFixed(1)}" y="${(by + 10).toFixed(1)}" text-anchor="${anchor}" fill="${view.color[p.r.model]}">${esc(text)}</text>`;
        break;
      }
    }
    view.costPts = pts.map((p) => ({ ...p, px: sx(p.x), py: sy(p.y) }));
    view.costScale = W / box.clientWidth;
    box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" width="100%" role="img" aria-label="${esc(t('Score against {label}', { label: costLabel(axis) }))}">${svg}</svg>`;
  }

  // per setting: how many rows, their median score, and the median change against thinking off for models that have both
  function renderSettingTable(rows, benchId, axis) {
    const settings = META.settings.map((s) => s.id).filter((id) => rows.some((r) => r.setting === id));
    const pts = rows.map((r) => costPoint(r, benchId, axis) || (benchId === '__avg' ? null : nodeCostPoint(r, view.costParts.parts, axis))).filter((p) => p && p.y != null);
    const base = new Map(pts.filter((p) => p.r.setting === 'think-off').map((p) => [p.r.model, p]));
    const body = settings.map((s) => {
      const ps = pts.filter((p) => p.r.setting === s);
      const paired = ps.filter((p) => s !== 'think-off' && base.has(p.r.model));
      const dy = median(paired.map((p) => p.y - base.get(p.r.model).y));
      const rx = median(paired.filter((p) => p.x && base.get(p.r.model).x).map((p) => p.x / base.get(p.r.model).x));
      const sign = (v) => (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(1);
      return `<tr><td><span class="badge ${esc(s)}">${esc(SETTING_LABEL[s] || s)}</span></td><td>${ps.length}</td><td>${fmtScore(median(ps.map((p) => p.y)))}</td>
        <td>${dy == null ? '–' : `${sign(dy)} <span class="muted">(${paired.length})</span>`}</td><td>${rx == null ? '–' : '×' + rx.toFixed(1)}</td></tr>`;
    }).join('');
    $('#setting-table').innerHTML = `<thead><tr><th>Thinking</th><th>${t('Rows')}</th><th>${t('Median score')}</th>
      <th title="${esc(t('Median over models evaluated both with thinking off and in this setting'))}">${t('Score vs. thinking off')}</th>
      <th title="${esc(t('Median ratio over the same models'))}">${esc(t('{label} vs. thinking off', { label: costLabel(axis) }))}</th></tr></thead><tbody>${body}</tbody>`;
  }

  const costBox = $('#cost-chart');
  function highlight(mi) {
    if (costBox.dataset.hl === String(mi ?? '')) return;
    costBox.dataset.hl = mi ?? '';
    costBox.querySelectorAll('.hl').forEach((el) => el.classList.remove('hl'));
    costBox.classList.toggle('hl-on', mi != null);
    if (mi != null) costBox.querySelectorAll(`[data-mi="${mi}"]`).forEach((el) => el.classList.add('hl'));
  }
  costBox.addEventListener('mousemove', (e) => {
    const svg = costBox.querySelector('svg');
    if (!svg || !view.costPts) return;
    const rect = svg.getBoundingClientRect();
    const k = svg.viewBox.baseVal.width / rect.width;
    const mx = (e.clientX - rect.left) * k, my = (e.clientY - rect.top) * k;
    let best = null, bd = 14 * k;
    for (const p of view.costPts) {
      const d = Math.hypot(p.px - mx, p.py - my);
      if (d < bd) { bd = d; best = p; }
    }
    if (!best) { highlight(null); hideTip(); return; }
    highlight(view.colorIdx[best.r.model]);
    const bs0 = state.costBench === '__avg' ? [] : P.benchesOf(view.costNodes.get(state.costBench).node);
    const run0 = bs0.length === 1 ? best.r.runs[bs0[0].bench.id] : null;
    showTip(`<b>${esc(best.r.model)}</b> (${esc(SETTING_SHORT[best.r.setting] || best.r.setting)})<br>${t('Score')} ${fmtScore(best.y)}<br>${esc(costLabel(state.costAxis))}: ${esc(COST_AXES[state.costAxis].fmt(best.x))}` +
      (run0?.gpu ? `<br>${esc(run0.gpu.replace('NVIDIA GeForce ', ''))}` : ''), e.clientX, e.clientY);
  });
  costBox.addEventListener('mouseleave', () => { highlight(null); hideTip(); });

  function sortArrow(key) {
    return state.sort.key === key ? `<span class="arrow">${state.sort.dir < 0 ? '▼' : '▲'}</span>` : '';
  }

  const axisLabel = (id) => t(META.axes.find((a) => a.id === id)?.label || id);

  // 머리글 줄 이름표: Model 칸 위에 줄 순서대로 쌓는다. 끌어서 순서를 바꾸고 × 로 빼고 ＋ 로 더한다
  function axisTags() {
    const used = new Set(state.axes);
    const rest = META.axes.filter((a) => !used.has(a.id));
    // 왼쪽이 머리글 맨 윗줄이다. ‹ › 로 한 칸씩 옮기고, 끌어서 옮길 수도 있다
    const n = state.axes.length;
    const mv = (a, i, d) => `<button type="button" class="axis-mv" data-axis-move="${esc(a)}" data-dir="${d}"${i + d < 0 || i + d >= n ? ' disabled' : ''} aria-label="${esc(t(d < 0 ? 'Move {name} earlier' : 'Move {name} later', { name: axisLabel(a) }))}">${d < 0 ? '‹' : '›'}</button>`;
    // ▸ 는 뒤 이름표와 한 덩어리로 묶어 줄바꿈 때 줄 끝에 홀로 남지 않게 한다
    const tags = state.axes.map((a, i) => `<span class="axis-item">${i ? '<span class="axis-sep">▸</span>' : ''}<span class="axis-tag" draggable="true" tabindex="0" data-axis="${esc(a)}" title="${esc(t('Use ‹ › or drag to change the order (or Alt+←/→)'))}">${n > 1 ? mv(a, i, -1) : ''}<span class="axis-name">${esc(axisLabel(a))}</span>${n > 1 ? mv(a, i, 1) : ''}${n > 1 ? `<button type="button" class="axis-x" data-axis-remove="${esc(a)}" aria-label="${esc(t('Remove the {name} row', { name: axisLabel(a) }))}">×</button>` : ''}</span></span>`).join('');
    const add = rest.length ? `<span class="axis-add"><button type="button" class="axis-add-btn" data-axis-menu aria-expanded="${view.axisMenu ? 'true' : 'false'}" title="${esc(t('Add a header row'))}">＋</button>${view.axisMenu ? `<span class="axis-menu">${rest.map((a) => `<button type="button" data-axis-add="${esc(a.id)}">${esc(t(a.label))}</button>`).join('')}</span>` : ''}</span>` : '';
    return `<div class="axis-tags">${tags}${add}</div>`;
  }

  // 머리글 칸: 묶음 이름, 펼치기 버튼, benchmark 면 언어·이미지·대표 지표·data 링크
  function nodeHead(node) {
    const b = node.axis === 'benchmark' ? firstLeaf(node).bench : null;
    const caret = node.expandable && node.children.length ? `<span class="caret">▸</span>` : '';
    const name = node.expandable && node.children.length
      ? `<button type="button" data-node="${esc(node.key)}" aria-expanded="${node.open}" title="${esc(t(node.open ? 'Hide what is inside' : 'Show what is inside'))}">${caret}${esc(node.label)}</button>`
      : `<span>${esc(node.label)}</span>`;
    const extra = b ? `${langBadge(b.language)}${imageBadge(b)}<span class="metric" title="${esc(t('Main metric'))}">${esc(b.metric_short || '')}</span><a class="ds" href="${esc(b.dataset_url)}" target="_blank" rel="noopener" title="${esc(t('Dataset'))}">data</a>` : '';
    return `<span class="bh-label">${name}${extra}</span>`;
  }

  // Average 에 넣을 benchmark 와, 이미지를 못 받는 모델의 이미지 칸 처리
  // Average 패널은 표 밖(body)에 띄운다. 표 안에 두면 가로·세로 스크롤에 같이 밀리고 표 테두리에 잘린다
  const avgPop = document.createElement('div');
  avgPop.className = 'avg-panel';
  avgPop.setAttribute('role', 'dialog');
  avgPop.setAttribute('aria-label', t('Benchmarks in the average'));
  avgPop.hidden = true;
  document.body.append(avgPop);

  function avgPanel() {
    const list = META.benchmarks.map((b) => `<label><input type="checkbox" data-avg-bench="${esc(b.id)}"${state.avgChecked.has(b.id) ? ' checked' : ''}>${esc(b.name)}${imageBadge(b)}</label>`).join('');
    const radio = (v, t) => `<label><input type="radio" name="avg-textonly" value="${v}"${state.cannot === v ? ' checked' : ''}>${t}</label>`;
    return `<div class="avg-quick"><button type="button" data-avg-set="all">${t('All')}</button><button type="button" data-avg-set="text">${t('Text only')}</button><button type="button" data-avg-set="none">${t('None')}</button></div>
      <div class="avg-textonly"><span>${t('Benchmarks a model cannot take (for example, images for a text-only model):')}</span>${radio('zero', t('Count as 0'))}${radio('exclude', t('Leave out'))}</div>
      <div class="avg-list">${list}</div>`;
  }

  function closeAvgPanel() {
    view.avgPanel = false;
    avgPop.hidden = true;
    $('#table [data-avg-panel]')?.setAttribute('aria-expanded', 'false');
  }

  // 버튼 바로 아래에 둔다. 버튼이 왼쪽 고정 열 뒤로 가거나 화면 밖으로 나가면 닫는다
  function placeAvgPanel() {
    if (!view.avgPanel) return;
    const btn = $('#table [data-avg-panel]');
    if (!btn) { closeAvgPanel(); return; }
    const r = btn.getBoundingClientRect();
    const w = wrap.getBoundingClientRect();
    if (r.left < w.left + (view.frozenWidth || 0) - 4 || r.right > w.right + 4 || r.bottom < 0 || r.top > innerHeight) { closeAvgPanel(); return; }
    avgPop.style.left = Math.max(8, Math.min(r.left, innerWidth - avgPop.offsetWidth - 8)) + 'px';
    avgPop.style.top = r.bottom + 4 + 'px';
    avgPop.style.maxHeight = Math.max(160, innerHeight - r.bottom - 16) + 'px';
  }

  function showAvgPanel() {
    if (!view.avgPanel || state.mode !== 'score') { closeAvgPanel(); return; }
    const keep = avgPop.scrollTop;
    avgPop.innerHTML = avgPanel();
    avgPop.hidden = false;
    avgPop.scrollTop = keep;
    placeAvgPanel();
  }

  function renderHead() {
    const statLabel = t({ score: 'Average', time: 'Total time', tokens: 'Per item' }[state.mode]);
    // 열마다 머리글 줄에 보일 묶음들. leaf 는 맨 아래 줄에 이름이 나오므로 빼고 센다
    const hp = (c) => (c.kind === 'leaf' ? c.path.slice(0, -1) : c.path);
    const depth = Math.max(1, ...view.cols.map((c) => hp(c).length));
    const rows = Array.from({ length: depth }, () => '');
    rows[0] = `
      <th class="fz c-rank" rowspan="${depth + 1}">#</th>
      <th class="fz c-model ch-stat" rowspan="${depth + 1}" style="text-align:left!important">${axisTags()}<span data-sort="model" class="m-sort">${t('Model')} ${sortArrow('model')}</span></th>
      <th class="fz c-setting" rowspan="${depth + 1}">Thinking</th>
      <th class="fz fz-last c-params ch-stat" rowspan="${depth + 1}" data-sort="params">${t('Params')} ${sortArrow('params')}</th>
      <th class="bh" colspan="${summaryCols()}" rowspan="${depth}">${t('Summary')}</th>`;
    for (let L = 0; L < depth; L++) {
      for (let i = 0; i < view.cols.length; i++) {
        const path = hp(view.cols[i]);
        const node = path[L];
        if (!node) {
          // 이 열의 묶음이 위에서 끝났으면 아래 줄들을 빈 칸 하나로 덮는다
          if (L === path.length) rows[L] += `<th class="bh blank" rowspan="${depth - L}"></th>`;
          continue;
        }
        let span = 1;
        while (i + span < view.cols.length && hp(view.cols[i + span])[L] === node) span++;
        const top = L === 0 ? ` data-bench-head="${esc(node.key)}"` : '';
        rows[L] += `<th class="bh${node.open ? ' open' : ''}" colspan="${span}"${top} data-col="${esc(node.key)}">${nodeHead(node)}</th>`;
        i += span - 1;
      }
    }
    const pick = state.mode === 'score' ? `<button type="button" class="avg-pick" data-avg-panel aria-expanded="${view.avgPanel ? 'true' : 'false'}" title="${esc(t('Choose the benchmarks in the average'))}">${esc(t(state.avgChecked.size === 1 ? 'macro of {n} benchmark ▾' : 'macro of {n} benchmarks ▾', { n: state.avgChecked.size }))}</button>` : '';
    let last = '<tr>';
    const sk = summaryKey();
    const sumLabel = { irt: t('Std. score (IRT)'), std: t('Std. score (z)'), avg: statLabel }[sk];
    const sumHist = sk === 'avg' ? histogram(view.colStats.__avg, false, '__avg') : histogram(view.colStats['__' + sk], true, '__' + sk);
    const sumPick = state.mode === 'score' ? `<select class="sum-pick" data-sum-pick title="${esc(t('Score shown in this column'))}">${[['irt', t('Std. score (IRT)')], ['std', t('Std. score (z)')], ['avg', t('Average')]]
      .map(([v, l]) => `<option value="${v}"${v === sk ? ' selected' : ''}>${esc(l)}</option>`).join('')}</select>` : `<span class="ch-name">${sumLabel}</span>`;
    last += `<th class="ch first c-avg" data-sort="${sk}" data-col="__${sk}">${sumPick} ${sortArrow(sk)}${sumHist}${pick}</th>`;
    if (showRank()) last += `<th class="ch" data-sort="rank" data-col="__rank"><span class="ch-name">${t('Avg rank')} ${sortArrow('rank')}</span><svg width="70" height="16"></svg></th>`;
    const measure = t({ score: 'Score', time: 'Time', tokens: 'Tokens / item' }[state.mode]);
    for (const c of view.cols) {
      const isBench = P.isOfficial(c.node) || (c.kind === 'leaf' && !c.sub);
      // Benchmark 줄이 위에 없으면 leaf 이름만으로는 어느 benchmark 인지 모르므로 benchmark 이름을 붙인다
      const benchAbove = c.path.some((n) => n.axis === 'benchmark');
      const leafName = () => (c.sub ? (benchAbove ? c.sub.name : `${c.bench.name} · ${c.sub.name}`) : benchAbove ? measure : c.bench.name);
      const name = c.kind === 'leaf' ? leafName()
        : c.kind === 'sum' ? (isBench ? t('Overall') : 'macro') : isBench ? measure : 'macro';
      const grp = c.sub?.group ? `<span class="ch-group">${esc(c.sub.group)}</span>` : '';
      last += `<th class="ch${c.kind === 'leaf' && c.sub ? ' sub' : ' first'}" data-sort="${esc(c.id)}" data-col="${esc(c.id)}">${grp}<span class="ch-name">${esc(name)} ${sortArrow(c.id)}</span>${histogram(view.colStats[c.id], false, c.id)}</th>`;
    }
    return `<thead>${rows.map((r) => `<tr>${r}</tr>`).join('')}${last}</tr></thead>`;
  }

  // 요약 열 칸: 머리글에서 고른 값 하나(표준점수 IRT·z·평균)
  function summaryCell(r, summary, partial) {
    const sk = summaryKey();
    if (sk === 'irt') return `<td class="v first stat" data-col="__irt" style="${heat(r.irt, view.colStats.__irt)}">${fmtStd(r.irt)}${r.irt != null && r.irtN < META.benchmarks.length ? '*' : ''}</td>`;
    if (sk === 'std') return `<td class="v first stat" data-col="__std" style="${heat(r.std, view.colStats.__std)}">${fmtStd(r.std)}${r.std != null && r.stdM < r.stdN ? '*' : ''}</td>`;
    return `<td class="v first stat" data-col="__avg" style="${heat(summary, view.colStats.__avg)}">${fmt(summary)}${partial ? '*' : ''}</td>`;
  }

  function renderBody() {
    const ncols = 4 + summaryCols() + view.cols.length;
    let html = '<tbody>';
    for (const line of view.lines) {
      const r = line.row;
      const [org, ...rest] = r.model.split('/');
      const name = rest.length ? `<span class="m-org">${esc(org)}/</span>${esc(rest.join('/'))}` : esc(r.model);
      // 같은 모델의 다른 Thinking 설정 행은 표 안에서 펼치고, 모델 정보는 이름을 눌러 따로 뜨는 창으로 본다
      let more = '';
      if (line.parent && line.nVariants > 0) {
        const open = state.openModels.has(r.model);
        const n = line.nVariants;
        more = `<button type="button" class="vtoggle" data-variants="${esc(r.model)}" aria-expanded="${open}">${open ? '▾' : '▸'} ${esc(t(n > 1 ? '{n} more settings' : '{n} more setting', { n }))}</button>`;
      }
      const prec = precLabel(r.meta);
      const summary = summaryValue(r);
      const partial = state.mode === 'score' && r.avg != null && r.n < r.nOf;
      html += `<tr class="${line.child ? 'child' : ''}" data-row="${esc(r.key)}">
        <td class="fz c-rank">${line.rank ?? ''}</td>
        <td class="fz c-model"><button type="button" class="m-link" data-detail="${esc(r.key)}" title="${esc(t('Details of {model}', { model: r.model }))}">${name}</button>${prec ? `<span class="prec" title="${esc(t('Weights in {prec}', { prec }))}">${esc(prec)}</span>` : ''}<span class="m-sub"><span class="m-setting">thinking ${esc(SETTING_LABEL[r.setting] || r.setting)}</span>${more}</span></td>
        <td class="fz c-setting"><span class="badge ${esc(r.setting)}">${esc(SETTING_LABEL[r.setting] || r.setting)}</span>${r.greedy ? `<span class="dec" title="${esc(t('Greedy decoding (runs before 2026-11-05)'))}">greedy</span>`
          : ''}</td>
        <td class="fz fz-last c-params">${fmtParams(r.meta.params_b)}</td>
        ${summaryCell(r, summary, partial)}`;
      if (showRank()) html += `<td class="v stat">${r.avgRank == null ? '–' : r.avgRank.toFixed(1)}</td>`;
      for (const c of view.cols) {
        const res = cellResult(r, c);
        const v = res.value ?? null;
        const benchCell = c.bench && (c.node.axis === 'benchmark' || !c.sub);
        const pend = v == null && benchCell ? pendingFor(r, c.bench.id) : null;
        let text;
        let title = '';
        let cls = '';
        let tag = '';  // 툴팁 맨 위에 눈에 띄게 보일 짧은 이름(context too short 등)
        if (pend) { text = `<span class="pend ${pend}">${t(pend === 'running' ? 'running' : 'queued')}</span>`; cls = ` st-${pend}`; }
        else if (res.notYet) { text = `<span class="why">${t('not supported yet')}</span>`; tag = t('not supported yet'); title = t('This leaderboard does not run {bench} with thinking {setting} yet. Left out of averages.', { bench: c.bench ? c.bench.name : t('this benchmark'), setting: SETTING_LABEL[r.setting] || r.setting }); cls = ' st-notyet'; }
        else if (res.reason) {
          const [label, long] = (REASONS[res.reason] || [res.reason.replace(/_/g, ' '), '']).map((x) => (x ? t(x) : x));
          const detail = r.unsupportedDetail?.[c.bench?.id] ? ` ${r.unsupportedDetail[c.bench.id]}` : '';
          // 칸에는 빗금과 Average 에 들어가는 값(0)만 두고, 이유는 툴팁에 짧은 이름으로 크게 보인다
          text = res.cannot && v != null ? fmt(v) : '';
          tag = label;
          title = `${long}${detail} ${t(res.cannot ? 'Counted as 0 in averages.' : 'Left out of averages.')}`;
          cls = ' st-cannot';
        }
        // 결과도 없고 대기열에도 없는 benchmark 칸: 모든 칸을 평가하므로 앞으로 넣을 대상이다
        else if (v == null && c.bench && !r.runs[c.bench.id] && (c.node.leaf || P.isOfficial(c.node))) { text = `<span class="why">${t('to be added')}</span>`; title = t('Not evaluated yet and not in the queue yet. It will be added.'); cls = ' st-todo'; }
        else if (v == null && state.mode === 'time' && !(c.node.leaf ? !c.node.leaf.sub : P.isOfficial(c.node))) { text = ''; title = t('Eval time is measured per benchmark only'); }
        else {
          text = fmt(v) + (v != null && res.partial ? '*' : '');
          if (v != null && res.partial) title = t('Average over {m} of {n}', { m: res.m, n: res.n });
          if (v != null && res.micro != null) title += `${title ? '. ' : ''}macro ${fmtScore(v)}, micro ${fmtScore(res.micro)}`;
        }
        html += `<td class="v${c.kind === 'leaf' && c.sub ? ' sub' : ' first'}${v == null ? ' na' : ''}${cls}" data-col="${esc(c.id)}" style="${cls ? '' : heat(v, view.colStats[c.id])}"${title ? ` data-note="${esc(title)}"` : ''}${tag ? ` data-tag="${esc(tag)}"` : ''}>${text}</td>`;
      }
      html += '</tr>';
    }
    if (!view.lines.length) html += `<tr><td colspan="${ncols}" style="padding:24px;color:#6b7280">${t('No models match the filters.')}</td></tr>`;
    return html + '</tbody>';
  }

  function openDetail(r) {
    const dlg = $('#model-dialog');
    view.detailRow = r;
    $('#model-dialog-title').textContent = `${r.model} · thinking ${SETTING_LABEL[r.setting] || r.setting}${r.greedy ? ' · greedy decoding' : ''}`;
    $('#model-dialog-body').innerHTML = renderDetail(r);
    dlg.showModal();
  }

  // 평가한 GPU(여러 장이면 장 수까지)와 소프트웨어 버전. 같은 열이라도 서버마다 버전이 다를 수 있어 칸마다 보여 준다
  const gpuLabel = (run) => (run.gpu || '').replace('NVIDIA GeForce ', '') + (run.n_gpus > 1 ? ' × ' + run.n_gpus : '');
  const swLabel = (run) => {
    const v = run.versions || {};
    return [['vLLM', v.vllm], ['transformers', v.transformers], ['lm-eval', v.lm_eval]].filter(([, x]) => x).map(([k, x]) => `${k} ${x}`).join(' · ');
  };

  // Average 칸 툴팁: 체크한 benchmark 중 몇 개로 낸 평균인지, 빠진 것, greedy 로 채운 것
  function avgDetail(row) {
    const checked = META.benchmarks.filter((b) => state.avgChecked.has(b.id));
    const missing = checked.filter((b) => row.runs[b.id]?.score == null && !row.unsupported?.[b.id]);
    const items = [[t('Benchmarks'), t('average of {n} of the {of} checked', { n: row.n, of: row.nOf })], [t('Missing'), missing.map((b) => b.name).join(', ')]]
      .filter(([, v]) => v);
    return `<dl class="tip-grid">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  }

  // 표준점수 (IRT) 칸 툴팁: 계산법과 추정 정보
  function irtDetail(row) {
    const f = RES.irt?.fit;
    if (!f || row.irt == null) return `<div class="tip-note">${esc(t('Not in the IRT estimate yet.'))}</div>`;
    const how = t('{mean} + {sd} × z of the ability θ estimated with 2PL IRT from every item of every benchmark. z uses the reference models (rows that finished at least half of the benchmarks). Each benchmark weighs the same; the checked benchmarks do not change it. For models without image input, image items count as wrong (or are left out, following the setting for the average).',
      { mean: f.config.scale_mean, sd: f.config.scale_sd });
    const items = [['θ', row.irtTheta.toFixed(2)], [t('Benchmarks'), String(row.irtN)], [t('Estimated'), `${f.name} · ${f.n_items.toLocaleString('en-US')} ${t('items')}`]];
    return `<div class="tip-note">${esc(how)}</div><dl class="tip-grid">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>`;
  }

  // 표준점수 칸 툴팁: 계산법과, benchmark 별 z(원점수 − 기준 집단 평균) ÷ 표준편차
  function stdDetail(row) {
    const S = P.STANDARD;
    const zs = META.benchmarks.filter((b) => state.avgChecked.has(b.id) && view.stdStats?.has(b.id) && row.runs[b.id]?.score != null)
      .map((b) => { const st = view.stdStats.get(b.id); return [b.name, (row.runs[b.id].score - st.mean) / st.sd]; })
      .sort((a, b) => b[1] - a[1]);
    const how = t('{mean} + {sd} × the mean z over {m} of {n} benchmarks. z = (score − mean of the reference models) ÷ their standard deviation. Reference models: rows that finished at least half of the checked benchmarks.',
      { mean: S.mean, sd: S.sd, m: row.stdM, n: row.stdN });
    // benchmark 가 많으면 툴팁이 화면을 넘는다(2026-12-06). z 가 가장 높은 것·낮은 것 4개씩만 보이고 나머지는 개수만 적는다
    const line = ([name, z]) => `<dt>${esc(name)}</dt><dd>${z >= 0 ? '+' : '−'}${Math.abs(z).toFixed(2)}</dd>`;
    const K = 4;
    const list = zs.length <= 2 * K + 1 ? zs.map(line).join('')
      : zs.slice(0, K).map(line).join('') + `<dt>⋯</dt><dd>${esc(t('{n} more', { n: zs.length - 2 * K }))}</dd>` + zs.slice(-K).map(line).join('');
    return `<div class="tip-note">${esc(how)}</div>${list ? `<dl class="tip-grid">${list}</dl>` : ''}`;
  }

  // 대기열 상태. greedy 행이 권장 decoding 행 대신 보일 때는 그 칸의 권장 decoding job 이 대기·실행 중인지도 본다
  const pendingFor = (row, bench) => view.inProgress.get(`${row.model}|${row.raw}|${bench}`);

  // decoding 과 생성 한도: 모델 권장 sampling 값(없으면 greedy), 그리고 우리 평가의 생성 한도에 걸린 문항 비율(그중 같은 구절을 되풀이한 것)
  const decLabel = (run, row) => {
    if (row.greedy || run.setting?.startsWith('greedy-')) return t('greedy (runs before 2026-11-05)');
    if (!run.decoding) return '';
    const s = run.sampling;
    if (!s) return t('greedy (the model recommends no sampling)');
    const parts = [['temperature', s.temperature], ['top-p', s.top_p], ['top-k', s.top_k], ['min-p', s.min_p], ['presence penalty', s.presence_penalty], ['repetition penalty', s.repetition_penalty]]
      .filter(([, v]) => v != null).map(([k, v]) => `${k} ${v}`);
    return t("the model's recommended sampling: {parts}", { parts: parts.join(', ') });
  };
  const cutLabel = (run) => {
    const g = run.gen;
    if (!g || !g.items) return '';
    const n = (x) => x.toLocaleString('en-US');
    if (!g.cut) return t('no item hit it ({n} items)', { n: n(g.items) });
    return t('{c} of {n} items hit it', { c: n(g.cut), n: n(g.items) }) + (g.loop ? t(', {n} of them repeating the same text', { n: n(g.loop) }) : '');
  };

  function renderDetail(r) {
    const m = r.meta;
    const hf = `https://huggingface.co/${r.model}`;
    let rows = '';
    for (const b of META.benchmarks) {
      const run = r.runs[b.id];
      if (!run) { rows += `<tr><td>${esc(b.name)}</td><td colspan="10" style="color:#9ca3af">${t('not evaluated')}</td></tr>`; continue; }
      const issue = run.issue ? `<a href="${esc(run.issue)}">${t('request')}</a>` : '–';
      rows += `<tr><td>${esc(b.name)}</td><td>${fmtScore(run.score)}</td><td>${fmtTime(run.wall_seconds)}</td>
        <td>${run.output_tokens ? fmtTokens(run.output_tokens / b.n_items) : '–'}</td><td>${run.min_memory_gib != null ? run.min_memory_gib.toFixed(1) + ' GiB' : '–'}</td>
        <td>${esc(gpuLabel(run))}</td>
        <td>${esc(run.evaluated_at || '')}</td><td>${esc(run.versions?.lm_eval || '')}</td><td>${esc(run.versions?.vllm || '')}</td><td>${esc(run.versions?.transformers || '')}</td><td>${issue}</td></tr>`;
    }
    return `<div class="detail-box">
      <dl>
        <dt>${t('Model')}</dt><dd><a href="${esc(hf)}" target="_blank" rel="noopener">${esc(r.model)}</a></dd>
        <dt>Thinking</dt><dd>${esc(SETTING_LABEL[r.setting] || r.setting)}</dd>
        <dt>${t('Precision')}</dt><dd>${esc(precLabel(m) || 'BF16')}</dd>
        <dt>${t('Parameters')}</dt><dd>${m.params_b != null ? m.params_b.toFixed(2) + 'B' : '–'}</dd>
        <dt>${t('Architecture')}</dt><dd>${esc(m.architecture || '–')}</dd>
        <dt>${t('License')}</dt><dd>${esc(m.license || '–')}</dd>
        <dt>${t('Revision')}</dt><dd>${esc(m.revision || '–')}</dd>
      </dl>
      <table><thead><tr><th>Benchmark</th><th>${t('Score')}</th><th>${t('Eval time')}</th><th title="${esc(t('Generated tokens per item'))}">${t('Tokens / item')}</th><th title="${esc(t('Weights plus the KV cache of one 8,192-token request'))}">${t('Min. memory')}</th><th>GPU</th><th>${t('Evaluated')}</th><th>lm-eval</th><th>vLLM</th><th>transformers</th><th>${t('Request')}</th></tr></thead>
      <tbody>${rows}</tbody></table></div>`;
  }

  // frozen columns: left offsets follow the rendered widths (some columns are hidden on narrow screens)
  function placeFrozen() {
    const head = $('#table thead tr');
    if (!head) return;
    let left = 0;
    const lefts = [];
    for (const th of head.querySelectorAll('th.fz')) {
      lefts.push(left);
      if (getComputedStyle(th).display !== 'none') left += th.getBoundingClientRect().width;
    }
    view.frozenWidth = left;
    $('#table').style.setProperty('--frozen', left + 'px');
    for (const tr of $('#table').querySelectorAll('tr')) {
      tr.querySelectorAll('.fz').forEach((cell, i) => { cell.style.left = lefts[i] + 'px'; });
    }
    // 세로 스크롤 때 머리글 줄이 몇 줄이든 제자리에 붙어 있도록 줄마다 top 을 준다
    for (const tr of $('#table').querySelectorAll('thead tr')) {
      for (const th of tr.children) th.style.top = tr.offsetTop + 'px';
    }
  }

  // ---------- horizontal scrolling ----------
  const wrap = $('#wrap');
  const topbar = $('#topbar');
  let syncing = false;

  function syncTopbar() {
    $('#topbar-inner').style.width = $('#table').scrollWidth + 'px';
    topbar.style.visibility = $('#table').scrollWidth > wrap.clientWidth + 1 ? 'visible' : 'hidden';
    topbar.scrollLeft = wrap.scrollLeft;
  }
  topbar.addEventListener('scroll', () => {
    if (syncing) { syncing = false; return; }
    syncing = true;
    wrap.scrollLeft = topbar.scrollLeft;
  });
  wrap.addEventListener('scroll', () => {
    if (topbar.scrollLeft !== wrap.scrollLeft) {
      if (syncing) { syncing = false; } else { syncing = true; topbar.scrollLeft = wrap.scrollLeft; }
    }
    updateNav();
    hideTip();
  });

  function benchStops() {
    return [...document.querySelectorAll('#table th[data-bench-head]')].map((th) => th.offsetLeft - (view.frozenWidth || 0));
  }
  function jump(dir) {
    const x = wrap.scrollLeft;
    const stops = benchStops();
    const target = dir > 0 ? stops.find((s) => s > x + 4) : [...stops].reverse().find((s) => s < x - 4);
    wrap.scrollTo({ left: target ?? (dir > 0 ? wrap.scrollWidth : 0), behavior: 'smooth' });
  }
  function updateNav() {
    const max = wrap.scrollWidth - wrap.clientWidth;
    $('#prev-bench').disabled = wrap.scrollLeft <= 2;
    $('#next-bench').disabled = wrap.scrollLeft >= max - 2;
  }
  // 모델 정보 창: 닫기 버튼, 창 바깥(backdrop) 클릭, Esc 로 닫는다(Esc 는 dialog 기본 동작)
  $('#model-dialog-close').addEventListener('click', () => $('#model-dialog').close());
  $('#model-dialog').addEventListener('click', (e) => { if (e.target === e.currentTarget) e.currentTarget.close(); });
  $('#prev-bench').addEventListener('click', () => jump(-1));
  $('#next-bench').addEventListener('click', () => jump(1));

  wrap.addEventListener('keydown', (e) => {
    if (e.target.closest('input')) return;
    const step = 160;
    if (e.key === 'ArrowRight') { e.shiftKey ? jump(1) : wrap.scrollBy({ left: step }); e.preventDefault(); }
    else if (e.key === 'ArrowLeft') { e.shiftKey ? jump(-1) : wrap.scrollBy({ left: -step }); e.preventDefault(); }
    else if (e.key === 'Home' && !e.ctrlKey) { wrap.scrollTo({ left: 0 }); e.preventDefault(); }
    else if (e.key === 'End' && !e.ctrlKey) { wrap.scrollTo({ left: wrap.scrollWidth }); e.preventDefault(); }
  });
  // vertical wheel over the header row scrolls sideways
  wrap.addEventListener('wheel', (e) => {
    if (!e.target.closest('thead') || e.shiftKey) return;
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    wrap.scrollLeft += e.deltaY;
    e.preventDefault();
  }, { passive: false });

  // ---------- tooltip ----------
  const tip = $('#tip');
  function showTip(html, x, y) {
    tip.innerHTML = html;
    tip.hidden = false;
    const r = tip.getBoundingClientRect();
    tip.style.left = Math.min(x + 14, window.innerWidth - r.width - 8) + 'px';
    tip.style.top = (y + 16 + r.height > window.innerHeight ? y - r.height - 10 : y + 16) + 'px';
  }
  function hideTip() { tip.hidden = true; }

  function colById(id) {
    if (id === '__std') return { label: t('Standard score (z)') };
    if (id === '__irt') return { label: t('Standard score (IRT)') };
    if (id === '__avg') return { label: t({ score: 'Average score', time: 'Total eval time', tokens: 'Output tokens per item, generative benchmarks' }[state.mode]) };
    if (id === '__rank') return { label: t('Average rank (lower is better)') };
    const c = view.cols.find((c) => c.id === id) || view.cols.find((c) => c.node.key === id);
    if (!c) return { label: id };
    const names = c.path.map((n) => n.label);
    return { ...c, label: names.join(' · ') };
  }

  function tipForHeader(th) {
    const id = th.dataset.col;
    const c = colById(id);
    const st = view.colStats[c.id || id];
    const f = id === '__rank' ? (v) => v.toFixed(1) : fmt;
    let html = `<b>${esc(c.label || '')}</b>`;
    if (th.classList.contains('bh')) {
      if (c.node?.axis === 'benchmark' && c.bench) {
        const whole = esc(P.isOfficial(c.node) ? t('The benchmark column shows its official score.') : t('This column holds only the {bench} subtasks in this group, so it shows their macro average.', { bench: c.bench.name }));
        return html + `<br>${esc(I18N.field(c.bench, 'description'))}<br>${esc(t('{n} items · {metric}', { n: c.bench.n_items.toLocaleString('en-US'), metric: I18N.field(c.bench, 'metric_label') }))}<br>${whole}`;
      }
      if (c.node) return html + `<br>${esc(t('{axis}: macro average of the columns inside.', { axis: axisLabel(c.node.axis) }))}`;
      return html;
    }
    if (c.sub?.n_items) html += `<br>${esc(t('{n} items', { n: c.sub.n_items.toLocaleString('en-US') }))}`;
    if (!st) return html + `<br>${t('No values in the current view.')}`;
    return html + `<table>
      <tr><td>${t('Models')}</td><td>${st.n}</td></tr>
      <tr><td>${t('Mean')}</td><td>${f(st.mean)}</td></tr>
      <tr><td>${t('Median')}</td><td>${f(st.median)}</td></tr>
      ${id === '__rank' ? '' : `<tr><td>${t('Std')}</td><td>${f(st.sd)}</td></tr>`}
      <tr><td>${t('Min')}</td><td>${f(st.min.value)} · ${esc(st.min.row.model.split('/').pop())}</td></tr>
      <tr><td>${t('Max')}</td><td>${f(st.max.value)} · ${esc(st.max.row.model.split('/').pop())}</td></tr></table>`;
  }

  // 칸 툴팁: 머리(모델·설정) → benchmark 와 점수 → 결과·실행 항목 표 → 소프트웨어 버전(작게) 순으로 묶는다
  function tipForCell(td) {
    const row = ROWS.find((r) => r.key === td.closest('tr').dataset.row);
    const c = colById(td.dataset.col);
    const chips = [`thinking ${SETTING_LABEL[row.setting] || row.setting}`, row.greedy ? 'greedy decoding' : ''].filter(Boolean)
      .map((x) => `<span class="tip-chip">${esc(x)}</span>`).join('');
    const head = `<div class="tip-head"><b>${esc(row.model)}</b>${chips}</div><div class="tip-bench">${esc(c.label)}</div>`;
    const note = td.dataset.note ? `<div class="tip-note">${esc(td.dataset.note)}</div>` : '';
    if (td.dataset.tag) return `${head}<div class="tip-status"><span class="tip-tag">${esc(td.dataset.tag)}</span></div>${note}`;
    if (td.dataset.col === '__irt') return `${head}<div class="tip-score">${fmtStd(row.irt)}</div>${irtDetail(row)}`;
    if (td.dataset.col === '__std') return `${head}<div class="tip-score">${fmtStd(row.std)}</div>${stdDetail(row)}`;
    if (td.dataset.col === '__avg') return `${head}<div class="tip-score">${fmt(summaryValue(row))}</div>${state.mode === 'score' ? avgDetail(row) : ''}`;
    if (!c.bench) return `${head}<div class="tip-score">${fmt(cellValue(row, c))}</div>${note}`;
    const run = row?.runs[c.bench.id];
    if (!run) {
      const pend = pendingFor(row, c.bench.id);
      return `${head}<div class="tip-status">${t(pend === 'running' ? 'Being evaluated now' : pend ? 'Waiting in the evaluation queue' : 'Not evaluated yet')}</div>${note}`;
    }
    const items = [
      [t('Output'), run.output_tokens ? t('{n} tokens per item', { n: fmtTokens(run.output_tokens / c.bench.n_items) }) : ''],
      [t('Generation limit'), cutLabel(run)],
      ['Decoding', decLabel(run, row)],
      [t('Eval time'), t('{time} on {gpu}', { time: fmtTime(run.wall_seconds), gpu: gpuLabel(run) })],
      [t('Evaluated'), run.evaluated_at || ''],
    ].filter(([, v]) => v);
    const sw = swLabel(run);
    return `${head}<div class="tip-score">${fmt(cellValue(row, c))}<span>${esc(I18N.field(c.bench, 'metric_label') || '')}</span></div>${note}
      <dl class="tip-grid">${items.map(([k, v]) => `<dt>${esc(k)}</dt><dd>${esc(v)}</dd>`).join('')}</dl>${sw ? `<div class="tip-sw">${esc(sw)}</div>` : ''}
      <div class="tip-hint">${t('Click the cell to see one item the model got right and one it got wrong')}</div>`;
  }

  $('#table').addEventListener('mousemove', (e) => {
    const hb = e.target.closest('.hbin');
    if (hb) {
      const svg = hb.closest('svg');
      const fit = svg.dataset.fit === '1';
      const [a, b] = P.binEdges(Number(hb.dataset.bin), Number(svg.dataset.lo), Number(svg.dataset.hi));
      const on = hb.classList.contains('on');
      showTip(`<b>${esc(fmtEdge(a, fit))} – ${esc(fmtEdge(b, fit))}</b><br>${esc(t(Number(hb.dataset.n) === 1 ? '{n} row' : '{n} rows', { n: hb.dataset.n }))}` +
        `<div class="tip-hint">${esc(t(on ? 'Click to show all rows again' : 'Click to show only the rows in this range'))}</div>`, e.clientX, e.clientY);
      return;
    }
    const th = e.target.closest('th[data-col]');
    const td = e.target.closest('td[data-col]');
    if (th) showTip(tipForHeader(th), e.clientX, e.clientY);
    else if (td) showTip(tipForCell(td), e.clientX, e.clientY);
    else hideTip();
  });
  $('#table').addEventListener('mouseleave', hideTip);
  // 상단 누적 GPU 시간: 브라우저 기본 title 은 1초쯤 머물러야 떠서 안 뜨는 것처럼 보였다(2026-12-16). 표와 같은 tooltip 을 바로 띄운다
  $('#status-line').addEventListener('mousemove', (e) => {
    const g = e.target.closest('.gpu-hours');
    if (g) showTip(esc(g.dataset.tip), e.clientX, e.clientY);
    else hideTip();
  });
  $('#status-line').addEventListener('mouseleave', hideTip);
  $('#status-line').addEventListener('focusin', (e) => {
    const g = e.target.closest('.gpu-hours');
    if (g) { const r = g.getBoundingClientRect(); showTip(esc(g.dataset.tip), r.left, r.bottom - 10); }
  });
  $('#status-line').addEventListener('focusout', hideTip);

  // ---------- sample panel ----------
  // 벤치마크 칸을 누르면 오른쪽 패널에 그 모델이 맞힌 문항 하나와 틀린 문항 하나를 보인다(2026-11-07).
  // 데이터는 collect.py 가 만든 data/samples/<org__model>/<설정>.json. 칸의 결과가 greedy 면 greedy 파일을 연다
  const samplePanel = $('#sample-panel');
  const sampleCache = new Map();
  const sampleState = { row: null, bench: null, which: 'correct', data: null };
  const SHOT_BENCH = new Set(['mmlu_pro']);  // few-shot 을 쓰는 benchmark. 그 밖의 앞선 대화는 earlier turns

  async function loadSamples(model, setting) {
    const path = `data/samples/${model.replace('/', '__')}/${setting}.json`;
    if (!sampleCache.has(path)) sampleCache.set(path, fetch(path).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
    return sampleCache.get(path);
  }

  // 문항 본문(대화·이미지)은 benchmark 별 공용 파일(_items)에 있다. 문항 순서가 모든 모델에 같아 여러 모델이 같은 파일을 쓴다
  async function loadItem(bench, ref) {
    const path = `data/samples/items/${bench}/${ref}.json`;
    if (!sampleCache.has(path)) sampleCache.set(path, fetch(path).then((r) => (r.ok ? r.json() : {})).catch(() => ({})));
    return sampleCache.get(path);
  }

  let mathjax = null;
  function typeset(el) {
    if (!mathjax) {
      window.MathJax = { tex: { inlineMath: [['$', '$'], ['\\(', '\\)']], displayMath: [['$$', '$$'], ['\\[', '\\]']] }, svg: { fontCache: 'global' }, startup: { typeset: false } };
      mathjax = new Promise((res) => {
        const sc = document.createElement('script');
        sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/mathjax/3.2.2/es5/tex-svg.min.js';
        sc.onload = () => window.MathJax.startup.promise.then(res);
        sc.onerror = () => res();
        document.head.appendChild(sc);
      });
    }
    mathjax.then(() => window.MathJax?.typesetPromise?.([el]).catch(() => {}));
  }

  // 출력에서 thinking 을 떼어 낸다. 끝 표시는 모델마다 다르다(</think>, Gemma 4 <channel|>, gpt-oss final 채널)
  function splitThinking(raw) {
    if (!raw) return null;
    for (const end of ['</think>', '<channel|>', '<|channel|>final<|message|>']) {
      const i = raw.lastIndexOf(end);
      if (i >= 0) return raw.slice(0, i).replace(/^<\|channel>thought\n?|^<think>\n?|^<\|channel\|>analysis<\|message\|>/, '').trim();
    }
    return null;
  }

  function bubble(m, extra = '') {
    const role = m.role === 'assistant' && m.tool_calls ? 'assistant (tool call)' : m.role;
    let body = typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((c) => c.text || '').join('\n') : '';
    if (m.tool_calls) body += (body ? '\n' : '') + m.tool_calls.map((t) => `${t.function?.name}(${t.function?.arguments})`).join('\n');
    return `<div class="sp-msg ${m.role === 'tool' ? 'tool' : esc(m.role)}"><div class="sp-role">${esc(role)}</div><div class="sp-text">${esc(body)}</div>${extra}</div>`;
  }

  function chatHtml(item, bench) {
    const msgs = item.messages || [];
    const lastUser = msgs.map((m) => m.role).lastIndexOf('user');
    const sys = msgs.filter((m, i) => m.role === 'system' && i < lastUser);
    const shots = msgs.filter((m, i) => m.role !== 'system' && i < lastUser);
    const tail = lastUser >= 0 ? msgs.slice(lastUser) : msgs;
    const imgs = (item.images || []).map((src, i) => `<img src="${src}" alt="${esc(t('Image {i} of the item', { i: i + 1 }))}" data-zoom>`).join('');
    let h = sys.map((m) => bubble(m)).join('');
    if (shots.length) h += `<details class="sp-fold"><summary>${esc(SHOT_BENCH.has(bench) ? t('{n} worked examples (few-shot)', { n: shots.length / 2 }) : t('{n} earlier turns', { n: shots.length }))}</summary>${shots.map((m) => bubble(m)).join('')}</details>`;
    h += tail.map((m, i) => bubble(m, i === 0 ? imgs : '')).join('');
    const thinking = splitThinking(item.raw);
    const think = thinking ? `<details class="sp-think"><summary>Thinking${item.output_tokens ? esc(t(' · {n} tokens in total', { n: item.output_tokens.toLocaleString('en-US') })) : ''}${item.finish === 'length' ? t(' · hit the generation limit') : ''}</summary><div class="sp-text">${esc(thinking)}</div></details>` : '';
    h += `<div class="sp-msg model"><div class="sp-role">${t('model output')}</div>${think}<div class="sp-text">${esc(item.answer || t('(empty)'))}</div></div>`;
    return `<div class="sp-chat">${h}</div>`;
  }

  function gradeHtml(item, ok, bench) {
    const checked = bench === 'mih' || bench === 'ifeval';
    // IFEval·MIH 는 정답이 아니라 지시를 지켰는지 검사한다(target 값은 문항 번호라 보이지 않는다)
    const ref = checked ? t(bench === 'mih' ? 'every constraint of the higher-priority instruction' : "the prompt's verifiable instructions") : item.reference ?? '–';
    const ext = item.extracted != null && item.extracted !== item.answer ? `<dt>${t('Extracted')}</dt><dd>${esc(String(item.extracted).slice(0, 300))}</dd>` : '';
    return `<dl class="sp-grade ${ok ? 'ok' : 'bad'}"><dt>${t('Result')}</dt><dd class="sp-verdict">${t(ok ? 'Correct' : 'Wrong')}</dd><dt>${t(checked ? 'Checked by' : 'Reference')}</dt><dd>${esc(Array.isArray(ref) ? ref.join(', ') : ref)}</dd>${ext}</dl>`;
  }

  function renderSamplePanel() {
    const { row, bench, data } = sampleState;
    if (!row) { samplePanel.hidden = true; return; }
    const b = META.benchmarks.find((x) => x.id === bench);
    const run = row.runs[bench];
    const v = data?.[bench];
    const has = { correct: !!v?.correct, wrong: !!v?.wrong };
    if (v && !has[sampleState.which]) sampleState.which = has.correct ? 'correct' : 'wrong';
    const item = v?.[sampleState.which];
    if (item?.ref && !item.messages) {
      // 본문을 불러온 뒤 다시 그린다
      loadItem(bench, item.ref).then((body) => { Object.assign(item, { messages: [], images: [] }, body); if (sampleState.row === row) renderSamplePanel(); });
    }
    const dec = run ? decLabel(run, row) : '';
    let body;
    if (!data) body = `<p class="sp-note">${t('Loading…')}</p>`;
    else if (!v) body = `<p class="sp-note">${t('Sample answers for this cell are not ready yet.')}</p>`;
    else if (v.hidden) body = `<div class="sp-box">${esc(t('{bench} asks that its questions not be posted online in plain text, so this panel shows no question or output for it. The score in the table counts every item as usual.', { bench: b.name }))}</div>`;
    else if (!item) body = `<p class="sp-note">${t(sampleState.which === 'wrong' ? 'The model answered every item correctly.' : 'The model answered no item correctly.')}</p>`;
    else body = `<p class="sp-note">${esc(t('Item {id}', { id: item.item_id }))}${item.category ? ` · ${esc(item.category)}` : ''}${t(sampleState.which === 'correct' ? '. Picked at random from the items the model answered correctly.' : '. Picked at random from the items the model answered wrongly.')}</p>
      ${gradeHtml(item, sampleState.which === 'correct', bench)}${chatHtml(item, bench)}
      <p class="sp-note">${t('Shown as messages. Each model received them through its own chat template; templates without a system role put the system message into the first user turn.')}</p>`;
    const toggle = v && !v.hidden ? `<div class="sp-seg" role="group" aria-label="${t('Which item')}"><button type="button" class="ok" data-which="correct" aria-pressed="${sampleState.which === 'correct'}"${has.correct ? '' : ' disabled'}>${t('Correct item')}</button><button type="button" class="bad" data-which="wrong" aria-pressed="${sampleState.which === 'wrong'}"${has.wrong ? '' : ' disabled'}>${t('Wrong item')}</button></div>` : '';
    samplePanel.innerHTML = `<div class="sp-head"><div class="sp-title"><h2>${esc(row.model)}<span class="sp-sub">${esc(b.name)} · thinking ${esc(SETTING_LABEL[row.setting] || row.setting)}${dec ? ` · ${esc(dec)}` : ''}${run?.score != null ? t(' · score {s}', { s: fmtScore(run.score) }) : ''}</span></h2><button type="button" aria-label="${t('Close')}" data-sp-close>×</button></div>${toggle}</div><div class="sp-body">${body}</div>`;
    samplePanel.hidden = false;
    typeset(samplePanel.querySelector('.sp-body'));
  }

  async function openSample(row, bench) {
    const run = row.runs[bench];
    Object.assign(sampleState, { row, bench, which: 'correct', data: null });
    renderSamplePanel();
    const data = await loadSamples(row.model, run.setting);
    if (sampleState.row === row && sampleState.bench === bench) { sampleState.data = data; renderSamplePanel(); }
  }

  samplePanel.addEventListener('click', (e) => {
    if (e.target.closest('[data-sp-close]')) { sampleState.row = null; renderSamplePanel(); return; }
    const w = e.target.closest('[data-which]');
    if (w && !w.disabled) { sampleState.which = w.dataset.which; renderSamplePanel(); return; }
    const z = e.target.closest('img[data-zoom]');
    if (z) { const L = $('#lightbox'); L.querySelector('img').src = z.src; L.hidden = false; }
  });
  $('#lightbox').addEventListener('click', (e) => { e.currentTarget.hidden = true; });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!$('#lightbox').hidden) $('#lightbox').hidden = true;
    else if (sampleState.row) { sampleState.row = null; renderSamplePanel(); }
  });

  // ---------- interactions ----------
  $('#table').addEventListener('click', (e) => {
    const hb = e.target.closest('.hbin');
    if (hb) {
      const svg = hb.closest('svg');
      const bin = Number(hb.dataset.bin);
      const col = svg.dataset.hist;
      state.bin = state.bin?.col === col && state.bin.bin === bin ? null
        : { col, bin, lo: Number(svg.dataset.lo), hi: Number(svg.dataset.hi), fit: svg.dataset.fit === '1' };
      hideTip();
      render();
      return;
    }
    const cell = e.target.closest('td[data-col]');
    if (cell && cell.dataset.col !== '__avg' && cell.dataset.col !== '__std' && cell.dataset.col !== '__irt') {
      const row = ROWS.find((r) => r.key === cell.closest('tr').dataset.row);
      const c = colById(cell.dataset.col);
      if (row && c?.bench && row.runs[c.bench.id]) { hideTip(); openSample(row, c.bench.id); return; }
    }
    if (e.target.closest('[data-avg-panel]')) { view.avgPanel = !view.avgPanel; render(); return; }
    const mvb = e.target.closest('[data-axis-move]');
    if (mvb) {
      const i = state.axes.indexOf(mvb.dataset.axisMove), j = i + Number(mvb.dataset.dir);
      if (j < 0 || j >= state.axes.length) return;
      const axes = [...state.axes];
      [axes[i], axes[j]] = [axes[j], axes[i]];
      setAxes(axes);
      return;
    }
    const rm = e.target.closest('[data-axis-remove]');
    if (rm) { setAxes(state.axes.filter((a) => a !== rm.dataset.axisRemove)); return; }
    const add = e.target.closest('[data-axis-add]');
    if (add) { view.axisMenu = false; setAxes([...state.axes, add.dataset.axisAdd]); return; }
    if (e.target.closest('[data-axis-menu]')) { view.axisMenu = !view.axisMenu; render(); return; }
    if (e.target.closest('.axis-tags')) return;
    const nodeBtn = e.target.closest('[data-node]');
    if (nodeBtn) {
      const id = nodeBtn.dataset.node;
      // 누른 머리글이 화면에서 같은 자리에 남도록 가로 스크롤을 맞춘다
      const head = (k) => document.querySelector(`#table th[data-col="${CSS.escape(k)}"]`);
      const before = head(id)?.getBoundingClientRect().left;
      state.open.has(id) ? state.open.delete(id) : state.open.add(id);
      render();
      const th = head(id);
      if (th && before != null) wrap.scrollLeft += th.getBoundingClientRect().left - before;
      return;
    }
    const v = e.target.closest('[data-variants]');
    if (v) {
      const id = v.dataset.variants;
      state.openModels.has(id) ? state.openModels.delete(id) : state.openModels.add(id);
      render();
      return;
    }
    const d = e.target.closest('[data-detail]');
    if (d) {
      const line = view.lines.find((l) => l.row.key === d.dataset.detail);
      if (line) openDetail(line.row);
      return;
    }
    if (e.target.closest('a') || e.target.closest('[data-sum-pick]')) return;
    const s = e.target.closest('[data-sort]');
    if (s) {
      const key = s.dataset.sort;
      if (state.sort.key === key) state.sort.dir *= -1;
      else state.sort = { key, dir: key === 'model' || key === 'rank' || (state.mode !== 'score' && key !== 'params') ? 1 : -1 };
      render();
    }
  });

  $('#count').addEventListener('click', (e) => {
    if (e.target.closest('[data-bin-clear]')) { state.bin = null; render(); }
  });

  // 패널 밖을 누르거나 Esc 를 누르면 Average 패널을 닫는다
  document.addEventListener('click', (e) => {
    if (view.avgPanel && !e.target.closest('.avg-panel, [data-avg-panel]')) closeAvgPanel();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && view.avgPanel) closeAvgPanel();
  });
  window.addEventListener('scroll', placeAvgPanel, { passive: true });
  wrap.addEventListener('scroll', placeAvgPanel, { passive: true });

  avgPop.addEventListener('click', (e) => {
    // 패널을 다시 그리면 누른 단추가 문서에서 빠지므로, 바깥 클릭으로 오인해 닫지 않도록 여기서 멈춘다
    e.stopPropagation();
    const set = e.target.closest('[data-avg-set]');
    if (!set) return;
    const v = set.dataset.avgSet;
    state.avgChecked = new Set(META.benchmarks.filter((b) => v === 'all' || (v === 'text' && b.modality !== 'image')).map((b) => b.id));
    render();
  });
  $('#table').addEventListener('change', (e) => {
    if (!e.target.matches('[data-sum-pick]')) return;
    state.summary = e.target.value;
    state.sort = { key: state.summary, dir: -1 };
    render();
  });

  avgPop.addEventListener('change', (e) => {
    const cb = e.target.closest('[data-avg-bench]');
    if (cb) { cb.checked ? state.avgChecked.add(cb.dataset.avgBench) : state.avgChecked.delete(cb.dataset.avgBench); render(); return; }
    if (e.target.name === 'avg-textonly') { state.cannot = e.target.value; render(); }
  });

  // 머리글 줄 순서를 바꾼다. 줄이 바뀌면 묶음 key 가 달라지므로 펼친 상태는 비운다
  function setAxes(axes) {
    state.axes = axes;
    state.open.clear();
    render();
  }
  let dragAxis = null;
  $('#table').addEventListener('dragstart', (e) => {
    const t = e.target.closest('.axis-tag');
    if (!t) return;
    dragAxis = t.dataset.axis;
    e.dataTransfer.effectAllowed = 'move';
    e.dataTransfer.setData('text/plain', dragAxis);
  });
  $('#table').addEventListener('dragover', (e) => { if (dragAxis && e.target.closest('.axis-tag')) e.preventDefault(); });
  $('#table').addEventListener('drop', (e) => {
    const t = e.target.closest('.axis-tag');
    if (!dragAxis || !t || t.dataset.axis === dragAxis) return;
    e.preventDefault();
    const r = t.getBoundingClientRect();
    const rest = state.axes.filter((a) => a !== dragAxis);
    const at = rest.indexOf(t.dataset.axis) + (e.clientX > r.left + r.width / 2 ? 1 : 0);
    rest.splice(at, 0, dragAxis);
    dragAxis = null;
    setAxes(rest);
  });
  $('#table').addEventListener('dragend', () => { dragAxis = null; });
  $('#table').addEventListener('keydown', (e) => {
    const t = e.target.closest('.axis-tag');
    const back = e.key === 'ArrowLeft' || e.key === 'ArrowUp', fwd = e.key === 'ArrowRight' || e.key === 'ArrowDown';
    if (!t || !e.altKey || !(back || fwd)) return;
    e.preventDefault();
    const i = state.axes.indexOf(t.dataset.axis), j = i + (back ? -1 : 1);
    if (j < 0 || j >= state.axes.length) return;
    const axes = [...state.axes];
    [axes[i], axes[j]] = [axes[j], axes[i]];
    setAxes(axes);
    document.querySelector(`.axis-tag[data-axis="${CSS.escape(t.dataset.axis)}"]`)?.focus();
  });

  // 조건 단추의 이름표. 언어를 바꾸면 다시 채운다(눌린 상태는 state 에서 다시 읽는다)
  function fillControls() {
    const sf = $('#settings-filter');
    sf.querySelectorAll('label').forEach((l) => l.remove());
    for (const s of META.settings) {
      const n = ROWS.filter((r) => r.setting === s.id).length;
      sf.insertAdjacentHTML('beforeend', `<label class="${n ? '' : 'none'}" title="${esc(n ? t('{n} rows', { n }) : t('No results yet'))}"><input type="checkbox" value="${esc(s.id)}"${state.settings.has(s.id) ? ' checked' : ''}${n ? '' : ' disabled'}>${esc(s.label)} <span class="n">${n}</span></label>`);
    }
    const df = $('#decoding-filter');
    df.querySelectorAll('label').forEach((l) => l.remove());
    for (const [id, label, title] of [['rec', t('recommended'), t("Each model's recommended sampling, greedy when it recommends none")],
      ['greedy', 'greedy', t('Greedy decoding for every model (runs before 2026-11-05)')]]) {
      const n = ROWS.filter((r) => (r.greedy ? 'greedy' : 'rec') === id).length;
      df.insertAdjacentHTML('beforeend', `<label title="${esc(title)}"><input type="checkbox" value="${id}"${state.decodings.has(id) ? ' checked' : ''}>${esc(label)} <span class="n">${n}</span></label>`);
    }
    const cx = $('#cost-x');
    cx.querySelectorAll('label').forEach((l) => l.remove());
    cx.insertAdjacentHTML('beforeend', Object.entries(COST_AXES).map(([k, a]) =>
      `<label><input type="radio" name="cost-x" value="${k}"${k === state.costAxis ? ' checked' : ''}>${esc(t({ tokens: 'Output tokens', time: 'Eval time', memory: 'GPU memory', params: 'Parameters' }[k]))}</label>`).join(''));
  }

  function setupControls() {
    for (const s of META.settings) state.settings.add(s.id);
    fillControls();
    const sf = $('#settings-filter');
    sf.addEventListener('change', (e) => {
      e.target.checked ? state.settings.add(e.target.value) : state.settings.delete(e.target.value);
      render();
    });
    const df = $('#decoding-filter');
    df.addEventListener('change', (e) => {
      e.target.checked ? state.decodings.add(e.target.value) : state.decodings.delete(e.target.value);
      render();
    });
    const zf = $('#size-filter');
    for (const b of SIZE_BUCKETS) zf.insertAdjacentHTML('beforeend', `<label><input type="checkbox" value="${b.id}" checked>${b.label}</label>`);
    zf.addEventListener('change', (e) => {
      e.target.checked ? state.sizes.add(e.target.value) : state.sizes.delete(e.target.value);
      render();
    });
    $('#mode').addEventListener('change', (e) => {
      state.mode = e.target.value;
      state.sort = state.mode === 'score' ? { key: state.summary, dir: -1 } : { key: 'avg', dir: 1 };
      render();
    });
    $('#group-variants').addEventListener('change', (e) => { state.group = e.target.checked; render(); });
    const q = $('#q');
    let timer;
    q.addEventListener('input', () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try { state.query = parseQuery(q.value); q.classList.remove('invalid'); q.title = ''; }
        catch (err) { q.classList.add('invalid'); q.title = t('Invalid regular expression'); return; }
        render();
      }, 120);
    });
    const cb = $('#cost-bench');
    cb.addEventListener('change', () => { state.costBench = cb.value; render(); });
    $('#cost-x').addEventListener('change', (e) => { state.costAxis = e.target.value; render(); });
    NARROW.addEventListener('change', () => render());  // 화면을 돌려 폭이 바뀌면 Avg rank 열을 다시 정한다
    let rt;
    window.addEventListener('resize', () => {
      placeFrozen(); syncTopbar(); updateNav();
      clearTimeout(rt);
      rt = setTimeout(() => renderCost(ROWS.filter(matches)), 150);
    });
  }

  // benchmark 목록: 한 줄 요약(이름, 언어, 문항 수, 채점)만 보이고, 누르면 설명과 링크가 펼쳐진다
  function benchLinks(b) {
    const link = b.protocol_url ? `<a href="${esc(b.protocol_url)}">${esc(t('official {name} code', { name: b.protocol_name || '' }))}</a>` : '';
    return `lm-eval task <code>${esc(b.lm_eval_task)}</code>${link ? t(' (prompt and answer extraction from the {link})', { link }) : ''}
      · <a href="${esc(b.dataset_url)}">${t('dataset')}</a>${b.paper_url ? ` · <a href="${esc(b.paper_url)}">${t('paper')}</a>` : ''}`;
  }
  // 목록이 길어서 입력(텍스트·이미지)으로 나누고, 넓은 화면에서는 두 열로 놓는다
  function renderBenchList() {
    const item = (b) => `
      <details class="lb-bench"><summary><span class="lb-bench-name">${esc(b.name)}</span>${langBadge(b.language)}
        <span class="lb-bench-meta" title="${esc(I18N.field(b, 'metric_label'))}">${esc(t('{n} items · {metric}', { n: b.n_items.toLocaleString('en-US'), metric: I18N.field(b, 'metric_label') }))}</span></summary>
        <p>${esc(t('{desc} Score: {metric}.', { desc: I18N.field(b, 'description'), metric: I18N.field(b, 'metric_label') }))}</p>
        <p>${benchLinks(b)}</p></details>`;
    const groups = [[t('Text'), META.benchmarks.filter((b) => b.modality !== 'image')], [t('Image'), META.benchmarks.filter((b) => b.modality === 'image')]];
    $('#bench-list').innerHTML = `<h2>${t('Benchmarks')}</h2><p class="lb-help">${t('Click a benchmark to see how it is run and scored.')}</p>` + groups.filter(([, bs]) => bs.length).map(([name, bs]) =>
      `<h3 class="lb-bench-group">${name} <span class="muted">${bs.length}</span></h3><div class="lb-bench-grid">${bs.map(item).join('')}</div>`).join('');
  }

  // How to contribute 는 기본으로 펼쳐 두고, 접으면 이 브라우저에서는 다음에도 접힌 채로 연다
  const contribute = $('#contribute');
  try { if (localStorage.getItem('lb-contribute') === 'closed') contribute.open = false; } catch (e) { /* 저장소를 못 쓰면 펼친 채로 둔다 */ }
  contribute.addEventListener('toggle', () => {
    try { localStorage.setItem('lb-contribute', contribute.open ? 'open' : 'closed'); } catch (e) { /* 무시 */ }
  });

  // 갱신 시각만 적는다. 몇 개가 돌고 있는지는 표의 running·queued 칸이 보여 준다
  function statusLine() {
    if (!RES.generated_at || RES.sample) return;
    const at = new Date(RES.generated_at).toLocaleString('en-CA', { timeZone: 'Asia/Seoul', hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
    const text = t('Last updated {t} KST.', { t: at.replace(',', '') }) + ((RES.in_progress || []).length ? t(' Cells marked queued or running are still being evaluated.') : '');
    // 누적 GPU 시간(2026-12-16 사용자: 이 leaderboard 를 만드는 데 든 누적 GPU hours)
    const g = P.gpuHours(RES.runs);
    const hours = (h) => Math.round(h).toLocaleString('en-US');
    const gpuTip = t('Sum over the {n} runs shown here of eval time × number of GPUs. Retried attempts, weight downloads and runs without a recorded time are not counted, so the actual GPU time is higher.', { n: g.runs.toLocaleString('en-US') });
    // GPU 이름과 시간이 한 줄에 섞여 읽기 어려워(2026-12-16 사용자) GPU 마다 칩으로 나눈다: 이름은 옅게, 시간은 진하게
    const chips = g.byGpu.map(([k, h]) => `<span class="gpu-chip"><span class="gpu-name">${esc(k)}</span> <b>${esc(hours(h))} h</b></span>`).join('');
    const gpuHtml = g.runs ? `<span class="gpu-line"><span class="gpu-hours" tabindex="0" data-tip="${esc(gpuTip)}">${esc(t('{h} GPU·hours of evaluation', { h: hours(g.total) }))}</span>${chips}</span>` : '';
    $('#status-line').innerHTML = esc(text) + gpuHtml;
  }

  // 언어 단추: index.html 문구는 i18n.js 가 바꾸고, JS 가 그린 것은 다시 그린다. 고른 언어는 다음 방문에도 쓴다
  $('.lb-lang').addEventListener('click', (e) => {
    const b = e.target.closest('[data-lang]');
    if (!b || b.dataset.lang === I18N.lang) return;
    I18N.set(b.dataset.lang);
    avgPop.setAttribute('aria-label', t('Benchmarks in the average'));
    if (!META) return;
    fillControls();
    statusLine();
    renderBenchList();
    render();
    if (sampleState.row) renderSamplePanel();
    if ($('#model-dialog').open && view.detailRow) openDetail(view.detailRow);
  });

  // ?data=sample loads placeholder results that cover every thinking setting
  const RESULTS = new URLSearchParams(location.search).get('data') === 'sample' ? 'data/results.sample.json' : 'data/results.json';
  Promise.all([fetch('data/benchmarks.json').then((r) => r.json()), fetch(RESULTS).then((r) => r.json())])
    .then(([meta, res]) => {
      META = meta;
      RES = res;
      $('#sample-note').hidden = !res.sample;
      statusLine();
      CELLS = P.cells(META);
      state.avgChecked = new Set(META.benchmarks.map((b) => b.id));
      buildRows();
      setupControls();
      renderBenchList();
      render();
    })
    .catch((err) => {
      $('#table').innerHTML = `<tbody><tr><td style="padding:24px;color:#b91c1c">${esc(t('Could not load leaderboard data: {msg}', { msg: err.message }))}</td></tr></tbody>`;
    });
})();
