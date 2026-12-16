// 열 묶음 계산: benchmark·subtask 칸에 단 속성으로 열 트리를 만들고, 묶음마다 평균을 낸다. DOM 을 쓰지 않는다.
// leaderboard.js 와 tests/leaderboard/pivot.test.mjs 가 globalThis.LBPivot 으로 쓴다.
(() => {
  'use strict';

  const NONE = '(none)';
  // micro 평균(문항 수 가중)은 정확도 계열 지표끼리만 뜻이 있다
  const ACCURACY_METRICS = ['exact_match', 'acc', 'prompt_level_strict_acc', 'relaxed_accuracy', 'all_correct'];
  const HIERARCHICAL = new Set(['domain']);

  // 점수 칸 목록. subtask 가 있으면 subtask 마다, 없으면 benchmark 자체가 한 칸이다
  function cells(meta) {
    const out = [];
    for (const b of meta.benchmarks) {
      const base = { ...(b.tags || {}), benchmark: [b.id] };
      if (b.subtasks && b.subtasks.length) {
        for (const s of b.subtasks) {
          out.push({ id: `${b.id}::${s.id}`, bench: b, sub: s, slice: s.slice !== false, tags: { ...base, ...(s.tags || {}), subtask: [`${b.id}::${s.id}`] } });
        }
        // subtask 가 모두 같은 문항을 다시 채점한 것(IFEval 등)이면 다른 줄 구성에서는 benchmark 자체를 한 칸으로 쓴다
        if (b.subtasks.every((s) => s.slice === false)) out.push({ id: b.id, bench: b, sub: null, slice: true, whole: true, tags: base });
      } else {
        out.push({ id: b.id, bench: b, sub: null, slice: true, tags: base });
      }
    }
    return out;
  }

  // 묶음 이름(언어, 분야 ...)은 화면 언어로 옮긴다(i18n.js). node 테스트처럼 i18n.js 가 없으면 그대로 둔다
  const tr = (s) => (globalThis.LBI18N ? globalThis.LBI18N.t(s) : s);

  // path 는 이 칸 위에 있는 줄들. Benchmark 줄이 위에 없으면 subtask 이름만으로는 어느 benchmark 것인지 몰라 이름을 붙인다
  function label(axis, value, cell, path = []) {
    if (value === NONE) return tr(NONE);
    if (axis === 'benchmark') return cell.bench.name;
    if (axis === 'subtask') return !cell.sub ? cell.bench.name : path.includes('benchmark') ? cell.sub.name : `${cell.bench.name} · ${cell.sub.name}`;
    return tr(value.split('/').pop());
  }

  // 한 칸이 이 단계에서 갖는 값들. 위아래 단계가 있는 속성은 prefix 아래의 다음 단계 값만 낸다
  function valuesAt(cell, axis, prefix) {
    // subtask 가 없는 benchmark 는 subtask 줄에서 묶음을 만들지 않고 그 자리의 칸이 된다
    if (axis === 'subtask' && !cell.sub) return [];
    const vals = cell.tags[axis];
    if (!vals || !vals.length) return prefix.length ? [] : [NONE];
    if (!HIERARCHICAL.has(axis)) return [...new Set(vals)];
    const out = [];
    for (const v of vals) {
      const parts = v.split('/');
      if (prefix.every((p, i) => parts[i] === p) && parts.length > prefix.length) {
        const next = parts.slice(0, prefix.length + 1).join('/');
        if (!out.includes(next)) out.push(next);
      }
    }
    return out;
  }

  // 같은 문항을 다르게 채점한 subtask(slice:false)는 benchmark·subtask 줄로만 내려갈 때 보인다
  const allowed = (cell, path) => cell.slice || (path.includes('benchmark') && path.every((a) => a === 'benchmark' || a === 'subtask'));

  function buildTree(cellList, axes, open) {
    function group(cs, depth, parentKey, path, prefix) {
      // 이 축의 위아래 단계를 다 내려왔으면 다음 축으로
      const axis = axes[depth];
      if (axis === undefined) return cs.map((c) => ({ key: `${parentKey}>${c.id}`, axis: null, value: c.id, label: `${c.bench.name}${c.sub ? ' · ' + c.sub.name : ''}`, depth: path.length, children: [], leaf: c, open: false, expandable: false }));
      const order = [];
      const members = new Map();
      const direct = [];
      for (const c of cs) {
        const vs = valuesAt(c, axis, prefix);
        if (!vs.length && !prefix.length) direct.push(c);
        for (const v of vs) {
          if (!members.has(v)) { members.set(v, []); order.push(v); }
          members.get(v).push(c);
        }
      }
      order.sort((a, b) => (a === NONE) - (b === NONE));
      const leaves = direct.map((c) => ({ key: `${parentKey}>${c.id}`, axis: null, value: c.id, label: c.bench.name, depth: path.length, children: [], leaf: c, open: false, expandable: false }));
      return order.map((v) => {
        const key = `${parentKey}>${axis}=${v}`;
        const sub = members.get(v);
        const deeper = HIERARCHICAL.has(axis) && v !== NONE && sub.some((c) => valuesAt(c, axis, v.split('/')).length);
        const nextPath = [...path, axis];
        let children;
        let calc = null;
        if (deeper) {
          children = group(sub, depth, key, nextPath, v.split('/'));
          // 더 깊은 단계 값이 없는 칸(예: "STEM" 만 단 칸)은 그 단계에서 바로 칸으로 둔다
          const flat = sub.filter((c) => !valuesAt(c, axis, v.split('/')).length);
          if (flat.length) children = children.concat(group(flat, depth + 1, key, nextPath, []));
          // 값은 아래 단계(Chemistry 등)가 아니라 다음 줄 기준으로 낸다: "Domain ▸ Benchmark"면 STEM 안 benchmark 별 점수의 평균
          const next = axes[depth + 1];
          calc = group(sub.filter((c) => allowed(c, next ? [...nextPath, next] : nextPath)), depth + 1, key, nextPath, []);
        } else {
          const next = axes[depth + 1];
          const kept = sub.filter((c) => allowed(c, next ? [...nextPath, next] : nextPath));
          // 이 묶음에 칸이 하나뿐이고 축이 끝났으면 그 칸 자체가 leaf 다
          children = !next && kept.length === 1 && axis === 'subtask' ? [] : group(kept, depth + 1, key, nextPath, []);
          if (!next && kept.length === 1 && axis === 'subtask') {
            return { key, axis, value: v, label: label(axis, v, kept[0], path), depth: path.length, children: [], leaf: kept[0], open: false, expandable: false };
          }
        }
        // subtask 가 없는 benchmark 는 그 자신 한 칸뿐이라 펼칠 것이 없다
        const expandable = !(axis === 'benchmark' && children.length === 1 && children[0].leaf && !children[0].leaf.sub);
        return { key, axis, value: v, label: label(axis, v, sub[0], path), depth: path.length, children, calc, leaf: null, open: expandable && open.has(key), expandable };
      // 아래 줄 때문에 칸이 하나도 남지 않은 묶음(예: slice:false subtask 아래 Domain 줄)은 뺀다
      }).filter((n) => n.leaf || n.children.length).concat(leaves);
    }
    // 같은 문항을 다시 채점한 subtask 는 Benchmark 가 맨 위이고 Benchmark·Subtask 줄뿐일 때만 보이고, 그 밖에는 benchmark 한 칸(whole)이 대신한다
    const alt = axes[0] === 'benchmark' && axes.every((a) => a === 'benchmark' || a === 'subtask');
    return group(cellList.filter((c) => (c.whole ? !alt : c.slice || alt)), 0, '', [], []);
  }

  // 모델이 받을 수 없는 칸이면 그 이유. 이미지를 못 받는 모델의 이미지 benchmark 는 모델 정보로 알고(opts.imageInput 이 없으면
  // row.meta.image_input), 그 밖의 이유(tool_calling, context_length 등)는 평가 쪽이 run 마다 남긴 row.unsupported 에서 온다
  function cannotReason(bench, row, run, opts) {
    if (run && run.score != null) return null;
    const input = opts.imageInput ?? row.meta?.image_input;
    if (bench.modality === 'image' && input === false) return 'image_input';
    return row.unsupported?.[bench.id] || null;
  }

  // 모델이 아니라 리더보드가 아직 그 설정(thinking 등)으로 돌리지 않는 benchmark
  const notYet = (bench, row) => Boolean(bench.settings && row.setting && !bench.settings.includes(row.setting));

  // 받을 수 없는 칸은 opts.cannot 에 따라 0점으로 세거나(zero) 평균에서 뺀다(exclude). 아직 안 돌리는 칸은 늘 뺀다
  function unavailable(bench, row, run, mode, opts) {
    if (notYet(bench, row) && !(run && run.score != null)) return { excluded: true, notYet: true };
    const reason = cannotReason(bench, row, run, opts);
    if (!reason) return null;
    if (opts.cannot === 'exclude') return { excluded: true, reason };
    return { value: mode === 'score' ? 0 : null, cannot: true, reason };
  }

  // benchmark 하나의 공식 값(점수·문항당 토큰·시간)
  function benchValue(bench, row, mode, opts) {
    const run = row.runs[bench.id];
    const u = unavailable(bench, row, run, mode, opts);
    if (u) return u;
    if (!run) return { value: null };
    if (mode === 'time') return { value: run.wall_seconds ?? null };
    if (mode === 'tokens') return { value: run.output_tokens ? run.output_tokens / bench.n_items : null };
    return { value: run.score ?? null };
  }

  function leafValue(cell, row, mode, opts) {
    if (!cell.sub) return benchValue(cell.bench, row, mode, opts);
    const run = row.runs[cell.bench.id];
    const u = unavailable(cell.bench, row, run, mode, opts);
    if (u) return u;
    if (!run || mode === 'time') return { value: null };
    if (mode === 'tokens') return { value: run.subtask_tokens?.[cell.sub.id] ?? null };
    const s = run.subtasks;
    return { value: s && !Array.isArray(s) ? s[cell.sub.id] ?? null : null };
  }

  // 여러 값을 단 칸은 한 묶음 아래 여러 번 나올 수 있어 한 번씩만 센다
  const leavesOf = (node) => [...new Map((function all(n) { return n.leaf ? [n.leaf] : n.children.flatMap(all); })(node).map((c) => [c.id, c])).values()];

  // benchmark 칸이 그 benchmark 의 칸을 모두 담고 있으면 공식 점수를 보인다. 일부(예: Chemistry 아래 MMLU-Pro)면 그 칸들의 평균이다
  function isOfficial(node) {
    return node.axis === 'benchmark' && benchesOf(node)[0].whole;
  }

  // 묶음 안의 benchmark 와, 그 benchmark 의 칸을 모두 담았는지(whole). 시간처럼 benchmark 단위로만 잰 값을 묶을 때 쓴다
  function benchesOf(node) {
    const by = new Map();
    for (const c of leavesOf(node)) {
      if (!by.has(c.bench.id)) by.set(c.bench.id, { bench: c.bench, cells: [] });
      by.get(c.bench.id).cells.push(c);
    }
    return [...by.values()].map(({ bench, cells }) => {
      const ids = new Set(cells.map((c) => c.id));
      const whole = cells.some((c) => !c.sub) || bench.subtasks.filter((s) => s.slice !== false).every((s) => ids.has(`${bench.id}::${s.id}`));
      return { bench, whole };
    });
  }

  function micro(node, row, mode, opts) {
    if (mode !== 'score') return null;
    const ls = leavesOf(node);
    if (!ls.length || !ls.every((c) => ACCURACY_METRICS.includes(c.bench.metric))) return null;
    let num = 0, den = 0;
    for (const c of ls) {
      const r = leafValue(c, row, mode, opts);
      if (r.excluded || r.value == null) continue;
      const w = (c.sub ? c.sub.n_items : c.bench.n_items) || 0;
      num += r.value * w;
      den += w;
    }
    return den ? num / den : null;
  }

  function mean(results) {
    const kept = results.filter((r) => !r.excluded);
    const vals = kept.filter((r) => r.value != null);
    const partial = vals.length < kept.length || vals.some((r) => r.partial);
    // 실제 결과 없이 이미지 칸 0점만 있고 나머지가 비었으면 숫자를 내지 않는다
    if (partial && vals.length && vals.every((r) => r.cannot)) return { value: null, partial, m: vals.length, n: kept.length };
    return { value: vals.length ? vals.reduce((a, r) => a + r.value, 0) / vals.length : null, partial, m: vals.length, n: kept.length };
  }

  function nodeValue(node, row, mode, opts = {}) {
    if (node.leaf) return { m: 1, n: 1, partial: false, micro: null, ...leafValue(node.leaf, row, mode, opts) };
    if (isOfficial(node)) {
      // benchmark 칸은 subtask 평균이 아니라 공식 점수다(MMLU-Pro 전체 정답률, BFCL 가중 overall 등)
      return { m: 1, n: 1, partial: false, micro: null, ...benchValue(leavesOf(node)[0].bench, row, mode, opts) };
    }
    if (mode === 'time') return { value: null, partial: false, m: 0, n: 0, micro: null };
    const r = mean((node.calc || node.children).map((c) => nodeValue(c, row, mode, opts)));
    return { ...r, micro: micro(node, row, mode, opts) };
  }

  // Average 열: 체크한 benchmark 들의 공식 값의 macro
  function average(row, meta, checked, mode, opts = {}) {
    const bs = meta.benchmarks.filter((b) => checked.has(b.id));
    if (!bs.length) return { value: null, partial: false, m: 0, n: 0 };
    return mean(bs.map((b) => benchValue(b, row, mode, opts)));
  }

  // 체크한 benchmark 의 절반도 끝내지 않은 행은 평균·평균 순위로 정렬할 때 나머지 행 아래로 보낸다(값은 그대로 보인다)
  const MIN_COVERAGE = 0.5;
  const belowCoverage = (row) => row.nOf > 0 && row.n / row.nOf < MIN_COVERAGE;

  // 표준점수(z) 설정(2026-12-06). 나중에 척도·기준 집단·하한을 바꿀 때 여기만 고친다. 결과 데이터(results.json)에는 원점수만 있고
  // 표준점수는 화면에서 매번 다시 계산하므로, 바꾸면 모든 행에 바로 반영된다.
  // - mean, sd: 보이는 척도. 50 이 기준 집단 평균, 60 이 1 표준편차 위(수능 탐구 과목 척도)
  // - minSd: benchmark 표준편차의 하한(점수 0~1 단위). 거의 모두 같은 점수인 benchmark 에서 작은 차이가 큰 z 로 부풀지 않게 한다
  // - anchorCoverage: 기준 집단. 체크한 benchmark 중 이 비율 이상을 푼 행만 평균·표준편차 계산에 쓴다(belowCoverage 와 같은 기준)
  // - minAnchor: 기준 집단이 이보다 적은 benchmark 는 표준점수에서 뺀다
  const STANDARD = { mean: 50, sd: 10, minSd: 0.05, anchorCoverage: MIN_COVERAGE, minAnchor: 2 };

  // 표준점수 열: rows 의 행마다 체크한 benchmark 별 z = (점수 − 기준 집단 평균) / 표준편차 를 평균해 STANDARD 척도로 낸다.
  // anchorRows 는 기준 집단 후보(검색·필터와 상관없이 전체 행을 넘긴다). 값은 Average 와 같은 benchValue(이미지 칸 처리 포함)를 쓴다
  function standardScores(rows, anchorRows, meta, checked, opts = {}) {
    const bs = meta.benchmarks.filter((b) => checked.has(b.id));
    const valuesOf = (row) => bs.map((b) => ({ b, ...benchValue(b, row, 'score', opts) })).filter((r) => !r.excluded);
    const anchors = anchorRows.filter((row) => {
      const vs = valuesOf(row);
      return vs.length && vs.filter((r) => r.value != null).length / vs.length >= STANDARD.anchorCoverage;
    });
    const stats = new Map();
    for (const b of bs) {
      const xs = anchors.map((row) => benchValue(b, row, 'score', opts)).filter((r) => !r.excluded && r.value != null).map((r) => r.value);
      if (xs.length < STANDARD.minAnchor) continue;
      const mu = xs.reduce((a, x) => a + x, 0) / xs.length;
      const sd = Math.sqrt(xs.reduce((a, x) => a + (x - mu) ** 2, 0) / xs.length);
      stats.set(b.id, { mean: mu, sd: Math.max(sd, STANDARD.minSd), rawSd: sd, n: xs.length });
    }
    const scores = new Map();
    for (const row of rows) {
      const vs = valuesOf(row);
      const zs = vs.filter((r) => r.value != null && stats.has(r.b.id)).map((r) => (r.value - stats.get(r.b.id).mean) / stats.get(r.b.id).sd);
      scores.set(row.key, {
        value: zs.length ? STANDARD.mean + STANDARD.sd * (zs.reduce((a, z) => a + z, 0) / zs.length) : null,
        m: zs.length,
        n: vs.filter((r) => stats.has(r.b.id)).length,
      });
    }
    return { scores, stats };
  }

  // 머리글 히스토그램의 구간(2026-12-16). 값 x(이미 화면 눈금으로 바꾼 값)가 [lo, hi] 를 bins 칸으로 나눈 몇 번째 칸인지.
  // 끝값 hi 는 마지막 칸에 넣는다. 머리글을 누르면 그 칸의 모델만 거르는 데도 같은 규칙을 쓴다
  const HIST_BINS = 14;
  function binOf(x, lo, hi, bins = HIST_BINS) {
    if (x == null || !(hi > lo)) return x == null ? -1 : 0;
    return Math.max(0, Math.min(bins - 1, Math.floor(((x - lo) / (hi - lo)) * bins)));
  }
  function binEdges(i, lo, hi, bins = HIST_BINS) {
    const w = (hi - lo) / bins;
    return [lo + i * w, i === bins - 1 ? hi : lo + (i + 1) * w];
  }

  // Score vs. cost 에서 모든 점을 같은 benchmark 로 비교할 묶음 고르기(2026-12-16). 끝낸 행이 많은 것부터 하나씩 더하면서
  // (묶음 크기 × 묶음을 모두 끝낸 행 수)가 가장 큰 앞부분을 쓴다. 고정 기준(보이는 행의 80%)은 thinking·greedy 행과 평가 중인 모델이
  // 늘어 어느 benchmark 도 넘지 못해 그래프가 비었다(가장 많이 끝낸 GPQA 도 75%).
  // items: 후보, rows: 보이는 행, done(item, row): 그 행이 그 후보를 끝냈는가. 반환: 고른 후보(원래 순서)
  function commonSet(items, rows, done) {
    const scored = rows.filter((r) => items.some((it) => done(it, r)));
    if (!scored.length) return [];
    const order = items.map((it, i) => ({ it, i, n: scored.filter((r) => done(it, r)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n || a.i - b.i);
    let alive = scored, best = 0, bestK = 0;
    order.forEach((x, k) => {
      alive = alive.filter((r) => done(x.it, r));
      if ((k + 1) * alive.length > best) { best = (k + 1) * alive.length; bestK = k + 1; }
    });
    return order.slice(0, bestK).sort((a, b) => a.i - b.i).map((x) => x.it);
  }

  // 이 leaderboard 를 만드는 데 든 GPU 시간(2026-12-16). 결과로 남은 run 의 평가 시간 × GPU 장수를 GPU 종류별로 더한다.
  // 다시 돌린 시도·weight 받기·시간이 없는 run 은 들어가지 않는다
  const gpuName = (g) => String(g || 'unknown').replace(/^NVIDIA\s+/, '').replace(/^GeForce\s+/, '').replace(/\s+Blackwell Server Edition$/, '');
  function gpuHours(runs) {
    const by = new Map();
    let n = 0;
    for (const r of runs || []) {
      if (r.wall_seconds == null) continue;
      const k = gpuName(r.gpu);
      by.set(k, (by.get(k) || 0) + (r.wall_seconds * (r.n_gpus || 1)) / 3600);
      n++;
    }
    const byGpu = [...by.entries()].sort((a, b) => b[1] - a[1]);
    return { total: byGpu.reduce((a, [, h]) => a + h, 0), byGpu, runs: n };
  }

  globalThis.LBPivot = { cells, buildTree, nodeValue, average, belowCoverage, isOfficial, benchesOf, standardScores, STANDARD, NONE, HIST_BINS, binOf, binEdges, commonSet, gpuHours };
})();
