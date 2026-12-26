// 評分引擎：網站與每日抓取程式共用同一份邏輯
// 規則格式：
//   單段  { dir, tiers:[{t, pts, range, state}], zero:[range, state] }
//   多段  { max, combine:"max", parts:[{ field?, dir, tiers, zero }] }  — 各段取最高分，不超過 max
//   狀態  { states:{ key:{pts, range, state} } }

export const parts = rule => !rule ? [] : rule.parts ? rule.parts : [rule];

export function partValue(part, ind) {
  if (!ind) return null;
  const v = part.field ? ind.fields?.[part.field] : ind.value;
  return v === undefined ? null : v;
}

export function evalPart(part, ind) {
  const v = partValue(part, ind);
  if (v === null) return { pts: 0, missing: true, tier: null };
  if (part.states) { const s = part.states[v]; return { pts: s?.pts ?? 0, tier: v }; }
  const n = Number(v);
  if (!Number.isFinite(n)) return { pts: 0, missing: true, tier: null };
  let best = null;
  for (const t of part.tiers) if (part.dir === 'below' ? n < t.t : n > t.t) { if (!best || t.pts > best.pts) best = t; }
  return { pts: best?.pts ?? 0, tier: best };
}

export function ruleMax(rule) {
  if (!rule) return 0;
  if (rule.max != null) return rule.max;
  return Math.max(0, ...parts(rule).flatMap(p => p.states ? Object.values(p.states).map(s => s.pts) : p.tiers.map(t => t.pts)));
}

export function scoreRule(rule, ind) {
  const max = ruleMax(rule);
  const res = parts(rule).map(p => evalPart(p, ind));
  const missing = res.length ? !!res[0].missing : true;
  const pts = Math.min(max, Math.max(0, ...res.map(r => r.pts)));
  return { pts, max, missing, parts: res };
}

export function levelFor(levels, score) {
  let idx = 0;
  levels.forEach((l, i) => { if (score >= l.min) idx = i; });
  return { ...levels[idx], index: idx };
}

export function scoreAll(config, indicators) {
  const out = {};
  for (const side of ['cbs', 'cts']) {
    let score = 0, max = 0, aPts = 0, aMax = 0, aAll = 0;
    const items = {};
    for (const def of config.indicators) {
      if (!def[side]) continue;
      const r = scoreRule(def[side], indicators?.[def.id]);
      items[def.id] = r;
      if ((def.tier || 'core') === 'core') { score += r.pts; max += r.max; }
      else if (def.tier === 'aux') { aAll += r.max; if (!r.missing) { aPts += r.pts; aMax += r.max; } }
    }
    const extremes = (config.extremes?.[side] || []).filter(x => {
      const v = Number(indicators?.[x.id]?.value);
      if (!Number.isFinite(v)) return false;
      return x.dir === 'below' ? v < x.t : x.dir === 'atleast' ? v >= x.t : v > x.t;
    });
    // 輔助確認：只以「有數值」的輔助指標計算比例
    const pct = aMax ? Math.round((aPts / aMax) * 100) : null;
    const bands = config.confirm?.bands || [];
    const band = pct == null ? null : levelFor(bands, pct);
    out[side] = { score, max, items, extremes, level: levelFor(config.levels[side], score), confirm: { pts: aPts, max: aMax, full: aAll, pct, band } };
  }
  return out;
}

// 歷史中「目前等級（或更高）」已連續幾天
export function streak(history, side, minScore) {
  let n = 0;
  for (let i = history.length - 1; i >= 0; i--) { if ((history[i][side] ?? -1) >= minScore) n++; else break; }
  return n;
}

export function indexZone(config, v) {
  if (v == null) return null;
  return levelFor(config.index?.zones || [{ min: 0, name: '' }], v);
}

// ---------- 操作計畫：逐日重播，有記憶的分批執行 ----------
// rows：每日 [{date, price, cbs, cts, idx, ma50w, cbsConfirm, ctsConfirm}]，由舊到新
// 規則：等級需持續 3 天才算數；已執行的批次會被記住；下一批距上一批至少 7 天；
//       買入批次執行後 CBS 跌回 8 分以下 → 暫停；指數連續 30 天 ≥ 50 視為抄底週期結束（重置）；
//       減倉批次在指數連續 30 天 < 40 後重置。
const minLast = (rows, i, k, n) => { let m = Infinity; for (let j = Math.max(0, i - n + 1); j <= i; j++) m = Math.min(m, rows[j][k] ?? 0); return m; };
// 視窗內有幾天符合條件
const countLast = (rows, i, n, f) => { let c = 0; for (let j = Math.max(0, i - n + 1); j <= i; j++) if (f(rows[j])) c++; return c; };
// 各批次的進場條件：CBS 達該級分數的天數，或週期指數低於門檻的天數（給較淺的熊市一條路）
export function batchReady(level, rows, i) {
  const b = level.batch, cf = b.confirm || { n: 3, of: 3 };
  const byScore = countLast(rows, i, cf.of, r => (r.cbs ?? 0) >= level.min) >= cf.n;
  const ix = b.index;
  // 機構投降：ETF 近 30 日淨流量落在上市以來最低的 etfBelow%
  const instOk = r => ix.etfBelow == null || (r.etf30p != null && r.etf30p <= ix.etfBelow);
  const byIndex = !!ix && countLast(rows, i, ix.of, r => r.idx != null && r.idx < ix.below && instOk(r)) >= ix.n;
  return { ok: byScore || byIndex, byScore, byIndex };
}
const medLast = (rows, i, k, n) => { const a = []; for (let j = Math.max(0, i - n + 1); j <= i; j++) a.push(rows[j][k] ?? 0); a.sort((x, y) => x - y); return a[a.length >> 1]; };

// 把每日快照記錄的極端信號（history[].ext，id 陣列）接到回放用的 rows 上；只處理 replayFrom 以後的日子
export function attachExtremes(config, rows, history) {
  const from = config.extremes?.replayFrom;
  if (!from || !Array.isArray(history)) return rows;
  const m = new Map(history.filter(h => h?.date >= from && Array.isArray(h.ext)).map(h => [h.date, h.ext]));
  return rows.map(r => (r.date >= from && m.has(r.date) ? { ...r, ext: m.get(r.date) } : r));
}

export function runPlan(config, rows, todayExtra = {}) {
  const LB = config.levels.cbs, LS = config.levels.cts, T = config.trend;
  const exFrom = config.extremes?.replayFrom || null;
  const st = { buy: { done: 0, last: -1e9, firstPrice: null, paused: false, hi: 0 }, sell: { done: 0, last: -1e9, cum: 0 }, idxHi: 0, idxLo: 0 };
  // 倉位：w = 現貨佔策略資金的比例
  // 倉位以「現貨佔策略資金 %」控制：抄底批次是下限、減倉與趨勢保護是上限
  // 以市值計算：units = 現貨數量（以 BTC 計），cash = 套利池；每天依價格與套利收益更新
  const start = config.position?.start ?? 30, apyDay = Math.pow(1 + (config.position?.poolApy ?? 0) / 100, 1 / 365);
  const P = { units: null, cash: 100 - start, w: start, buyAdded: 0, sellCut: 0, trendDone: 0 };
  const fmt = v => Math.round(v * 10) / 10;
  const mark = px => { const v = P.units * px; P.w = v / (v + P.cash) * 100; return v + P.cash; };
  const toTarget = (type, target, r, label) => {
    const total = mark(r.price), spot = P.units * r.price, want = total * target / 100;
    const before = P.w;
    let move = 0;
    if (type === 'buy' && spot < want) move = want - spot;
    if (type === 'sell' && spot > want) move = -(spot - want);
    P.units += move / r.price; P.cash -= move;
    mark(r.price);
    const delta = fmt(Math.abs(move) / total * 100);
    if (type === 'buy') P.buyAdded = fmt(P.buyAdded + delta); else P.sellCut = fmt(P.sellCut + delta);
    const e = { date: r.date, price: r.price, type, label, target, delta, before: fmt(before), after: fmt(P.w) };
    if (type === 'buy') { P.floor = target; P.cap = null; } else P.cap = P.cap == null ? target : Math.min(P.cap, target);
    ledger.push(e); return e;
  };
  // 只說目標比例；實際要買賣多少，用網站的計算工具依自己的持倉換算
  const moveText = (e, days, extra = '') => e.type === 'buy'
    ? `把現貨提高到總資金的 ${e.target}%（已達到就不用加）${days > 1 ? `，分 ${days} 天執行` : ''}${extra}。`
    : `把現貨降到總資金的 ${e.target}%（已低於就不用賣）${days > 1 ? `，分 ${days} 天執行` : ''}${extra}。`;
  const ledger = [];
  // ETH/BTC 濾網：ETH 相對便宜才配置 ETH，否則全買 BTC
  const ethSplit = (row, bb) => {
    const p = row?.ethPct, lim = config.ethFilter?.pct ?? 30;
    if (!bb.btc) return '';
    if (p == null) return `；買入部分 BTC ${bb.btc}% / ETH ${bb.eth}%`;
    return p <= lim ? `；買入部分 BTC ${bb.btc}% / ETH ${bb.eth}%（ETH/BTC 在近 4 年 ${Math.round(p)}% 百分位，ETH 相對便宜）`
      : `；這批全部買 BTC（ETH/BTC 在近 4 年 ${Math.round(p)}% 百分位，ETH 相對偏貴）`;
  };
  const out = [];
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i], isLast = i === rows.length - 1;
    if (P.units == null && r.price) P.units = start / r.price;
    if (i) P.cash *= apyDay;
    if (r.price) mark(r.price);
    const b3 = minLast(rows, i, 'cbs', 3), s3 = minLast(rows, i, 'cts', 3);
    const bLv = levelFor(LB, b3), sLv = levelFor(LS, s3);
    // 提示類等級用 7 天中位數，避免在門檻附近天天跳動
    const bMed = levelFor(LB, medLast(rows, i, 'cbs', 7)), sMed = levelFor(LS, medLast(rows, i, 'cts', 7));
    // 週期結束重置
    st.idxHi = (r.idx ?? 0) >= 50 ? st.idxHi + 1 : 0;
    st.idxLo = r.idx != null && r.idx < 40 ? st.idxLo + 1 : 0;
    if (st.buy.done && st.idxHi >= 30) {
      st.buy = { done: 0, last: -1e9, firstPrice: null, paused: false, hi: 0 }; P.buyAdded = 0; P.floor = null;
      // 抄底週期結束（週期指數連續 30 天 ≥ 50）：現貨若因上漲超過上限，降回 resetCap
      const rc = config.position?.resetCap;
      if (rc && r.price) { mark(r.price); if (P.w > rc + 0.5) st.resetEntry = toTarget('sell', rc, r, '抄底週期結束・現貨降回 ' + rc + '%'); }
    }
    if ((st.sell.done || P.sellCut) && st.idxLo >= 30) { st.sell = { done: 0, last: -1e9, cum: 0 }; P.sellCut = 0; P.cap = null; }
    const tr = trendState(config, rows.slice(Math.max(0, i - 500), i + 1));
    // 極端信號：replayFrom 起改讀每天記錄的 ext（2026-12-06 使用者核准），回放時不會因為隔天重算而消失；
    // 之前的日子維持舊做法（只在最後一天看當天值），不改寫歷史點位
    const ext = (exFrom && r.date >= exFrom && Array.isArray(r.ext)) ? (isLast && todayExtra.cbsExtremes?.length ? todayExtra.cbsExtremes : r.ext)
      : isLast ? (todayExtra.cbsExtremes || []) : [];
    let d = null;

    // --- 買入批次 ---
    const nextB = st.buy.done + 1, batchB = LB.filter(l => l.batch)[nextB - 1];
    if (batchB) {
      // 每一級都可以由「該級或更高等級」的條件觸發
      const rd = LB.filter(l => l.batch).slice(nextB - 1).map(l => batchReady(l, rows, i));
      const lvOk = rd.some(x => x.ok);
      const viaIndex = lvOk && !rd.some(x => x.byScore);
      const drop = st.buy.firstPrice && ((nextB === 2 && r.price <= st.buy.firstPrice * 0.8) || (nextB === 3 && r.price <= st.buy.firstPrice * 0.7));
      const extremeOk = nextB === 4 && ext.length && st.buy.done >= 1;
      const gapOk = i - st.buy.last >= 7;
      if (!st.buy.paused && (lvOk || drop || extremeOk) && (st.buy.done === 0 || gapOk)) {
        st.buy.done = nextB; st.buy.last = i; if (nextB === 1) st.buy.firstPrice = r.price;
        st.buy.entry = toTarget('buy', batchB.batch.target, r, batchB.batch.label + (viaIndex && !drop ? (rd.find(x => x.byIndex) && LB.filter(l => l.batch)[nextB - 1 + rd.findIndex(x => x.byIndex)].batch.index?.etfBelow != null ? '（機構資金路線）' : '（週期指數觸發）') : ''));
        P.sellCut = 0; st.sell = { done: 0, last: -1e9, cum: 0 };
      }
    }
    // 假底部：買入後 CBS 跌回 8 分以下「且」週期指數回升到 25 以上，才暫停後續批次
    const pz = config.buyPause || { cbs: 8, idx: 25 };
    if (st.buy.done && !st.buy.paused && (r.cbs ?? 0) <= pz.cbs && (r.idx ?? 100) >= pz.idx) { st.buy.paused = true; st.buy.pausedAt = i; }
    if (st.buy.paused && (b3 >= 12 || (r.idx != null && r.idx < 15))) st.buy.paused = false;
    // --- 減倉批次 ---
    const nextS = st.sell.done + 1, batchS = LS.filter(l => l.batch)[nextS - 1];
    if (batchS && sLv.index >= LS.indexOf(batchS) && (st.sell.done === 0 || i - st.sell.last >= 7)) {
      st.sell.done = nextS; st.sell.last = i;
      st.sell.entry = toTarget('sell', batchS.batch.target, r, batchS.batch.label);
    }
    // 趨勢保護：每進入新的一段，就把現貨上限降到該段目標
    const trCount = tr.stage ? T.stages.indexOf(tr.stage) + 1 : 0;
    if (trCount > P.trendDone) { for (let k = P.trendDone; k < trCount; k++) st.trendEntry = toTarget('sell', T.stages[k].target, r, T.stages[k].label); }
    P.trendDone = trCount;

    // --- 決定今天要說什麼（優先順序：正在執行 > 暫停 > 趨勢保護 > 已完成待命 > 預警/觀察 > 持有） ---
    const execB = st.buy.done && i - st.buy.last < LB.filter(l => l.batch)[st.buy.done - 1].batch.days;
    const execS = st.sell.done && i - st.sell.last < LS.filter(l => l.batch)[st.sell.done - 1].batch.days;
    if (execB) {
      const bb = LB.filter(l => l.batch)[st.buy.done - 1].batch, day = i - st.buy.last + 1;
      // 2026-12-13 起（使用者核准）：抄底批次觸發當天以市價一次買足，不掛限價（bb.exec）；舊設定的 limit 仍可顯示
      d = { tone: 'buy', title: `執行${bb.label}${bb.days > 1 ? `（第 ${day}/${bb.days} 天）` : '（今天）'}`, action: moveText(st.buy.entry, bb.days, `${ethSplit(rows[st.buy.last], bb)}${bb.exec ? `；${bb.exec}` : bb.limit ? `，限價 ${bb.limit}` : ''}`) };
    } else if (execS) {
      const sb = LS.filter(l => l.batch)[st.sell.done - 1].batch, day = i - st.sell.last + 1;
      d = { tone: 'sell', title: `執行${sb.label}（第 ${day}/${sb.days} 天）`, action: moveText(st.sell.entry, sb.days, '，換回的穩定幣投入套利') };
    } else if (st.buy.paused && i - st.buy.pausedAt <= 60) {
      d = { tone: 'wait', title: '暫停後續買入', action: `已執行到${LB.filter(l => l.batch)[st.buy.done - 1].batch.label}，CBS 跌回 ${r.cbs} 分，可能是假底部。已買部位續抱，CBS 重回 12 分且持續 3 天，或週期指數再跌破 15，再繼續。` };
    } else if (tr.stage && !st.buy.done) {
      const fresh = tr.below - tr.stage.days <= 7;
      d = fresh
        ? { tone: 'sell', title: tr.stage.label, action: st.trendEntry ? moveText(st.trendEntry, 1, '，換回的穩定幣投入套利') : tr.stage.text + '。' }
        : { tone: 'hold', title: `${tr.stage.label}已完成`, action: `現貨維持在總資金的 ${tr.stage.target}% 以下，剩餘核心倉位續抱；價格重新站上 50 週均線前不加碼，等待 CBS 抄底信號。` };
    } else if (st.buy.done) {
      const nb = LB.filter(l => l.batch)[st.buy.done];
      const lb = rows[st.buy.last];
      d = { tone: 'hold', title: `已完成${LB.filter(l => l.batch)[st.buy.done - 1].batch.label}`, action: `${lb ? `系統在 ${lb.date}（約 $${Math.round(lb.price).toLocaleString('en-US')}）觸發此批次（現貨提高到 ${LB.filter(l => l.batch)[st.buy.done - 1].batch.target}%）。` : ''}${nb ? `持有並等待：${nb.batch.trigger}，即啟動${nb.batch.label}（現貨提高到 ${nb.batch.target}%）。` : '四批已全部完成，現貨進入長期持有。'}` };
    } else if (st.sell.done) {
      const ns = LS.filter(l => l.batch)[st.sell.done];
      d = { tone: 'hold', title: `已完成${LS.filter(l => l.batch)[st.sell.done - 1].batch.label}`, action: ns ? `現貨維持在 ${P.cap ?? ''}% 以下：${ns.batch.trigger}，即啟動${ns.batch.label}（現貨降到 ${ns.batch.target}%）。` : `減倉計畫已完成，保留核心倉位。` };
    } else if (bLv.index >= 3 || sLv.index >= 3) {
      d = { tone: 'wait', title: '等待批次間隔', action: '等級已達標，但距離上一批不足 7 天，明天起再評估。' };
    } else if (!st.buy.done && (() => { const b1 = LB.find(l => l.batch); const ix = b1.batch.index; return (bMed.index >= 3) || (ix && r.idx != null && r.idx < ix.below); })()) {
      const b1 = LB.find(l => l.batch), cf = b1.batch.confirm || { n: 3, of: 3 }, ix = b1.batch.index;
      const nS = countLast(rows, i, cf.of, x => (x.cbs ?? 0) >= b1.min), nI = ix ? countLast(rows, i, ix.of, x => x.idx != null && x.idx < ix.below && (ix.etfBelow == null || (x.etf30p != null && x.etf30p <= ix.etfBelow))) : 0;
      const parts = [`CBS 達 ${b1.min} 分：近 ${cf.of} 天已有 ${nS}/${cf.n} 天`];
      if (ix) parts.push(`週期指數低於 ${ix.below}${ix.etfBelow != null ? ` 且 ETF 30 日流量在最低 ${ix.etfBelow}%` : ''}：近 ${ix.of} 天已有 ${nI}/${ix.n} 天`);
      d = { tone: 'wait', title: '抄底條件確認中', action: `${parts.join('；')}。任一條件達成即啟動第一批（現貨提高到 ${b1.batch.target}%）。` };
    } else if (sMed.index >= 3) {
      let n = 0; for (let j = i; j >= 0 && (rows[j].cts ?? 0) >= 12; j--) n++;
      d = { tone: 'wait', title: `止盈等級確認中（第 ${Math.min(n, 3)}/3 天）`, action: `CTS 達 12 分以上需持續 3 天，確認後啟動第一批減倉。` };
    } else if (sMed.index === 2) {
      d = { tone: 'sell', title: '準備減倉', action: '停止新增現貨：列好減倉價位與批次，等 CTS 達 12 分並持續 3 天。' };
    } else if (bMed.index === 2) {
      d = { tone: 'buy', title: '保留現金，準備抄底', action: '停止新增套利倉位，CBS 達 12 分並持續 3 天即啟動第一批。' };
    } else if (bMed.index === 1 || sMed.index === 1) {
      d = bMed.index === 1
        ? { tone: 'hold', title: '開始關注，準備資金', action: '市場轉弱但未達抄底區，確認套利資金可在 24–48 小時內提取。' }
        : { tone: 'hold', title: '檢查止盈計畫', action: '市場升溫但未達止盈區，先規劃減倉價位。' };
    } else {
      d = { tone: 'hold', title: '持有，不加不減', action: '抄底與止盈都未達觀察門檻，套利資金照常運作、現貨續抱。' };
    }
    d.notes = [];
    if (tr.stage && !d.title.startsWith('趨勢')) d.notes.push(`趨勢保護：跌破 50 週均線 ${tr.below} 天，現貨上限 ${tr.stage.target}%。`);
    else if (tr.stage) {
      d.notes.push(`前 120 天內市場曾過熱（${tr.armedBy}），之後跌破 50 週均線 $${Math.round(tr.ma).toLocaleString('en-US')} 已 ${tr.below} 天。`);
      if (tr.next) d.notes.push(`若再維持到第 ${tr.next.days} 天，執行${tr.next.label}。`);
    } else if (tr.armed && tr.ma && r.price > tr.ma && r.price / tr.ma < 1.1) d.notes.push(`市場近期曾過熱，價格距離 50 週均線只剩 ${((r.price / tr.ma - 1) * 100).toFixed(1)}%，跌破 3 天將啟動趨勢保護減倉。`);
    d.alloc = { buy: P.buyAdded, sell: P.sellCut };
    d.position = { spot: fmt(P.w), last: ledger[ledger.length - 1] || null };
    d.target = { floor: P.floor ?? null, cap: P.cap ?? null };
    d.trend = tr;
    out.push(d);
  }
  out.ledger = ledger;
  return out;
}

export function decide(config, sc, rows, index) {
  const plan = runPlan(config, rows, { cbsExtremes: sc.cbs.extremes || [] });
  const out = { ...plan[plan.length - 1] };
  out.notes = [...out.notes];
  const confB = sc.cbs.confirm?.band?.name, confS = sc.cts.confirm?.band?.name;
  if (out.tone === 'buy' && /執行/.test(out.title)) out.notes.push(confB === '弱' ? '輔助確認偏弱，建議把分批天數加倍、放慢節奏。' : confB === '強' ? '輔助確認強，可照計畫執行。' : '');
  if (out.tone === 'sell' && /執行|趨勢/.test(out.title) && confS === '弱') out.notes.push('輔助確認偏弱，可先減一半，其餘等確認轉強。');
  if (sc.cbs.extremes?.length) out.notes.push(`極端底部信號：${sc.cbs.extremes.map(x => x.label).join('、')}（可提前啟動第四批）。`);
  if (sc.cts.extremes?.length) out.notes.push(`極端頂部信號：${sc.cts.extremes.map(x => x.label).join('、')}。`);
  const at = n => rows[rows.length - 1 - n];
  const delta = (k, n) => { const a = at(0)?.[k], b = at(n)?.[k]; return a != null && b != null ? a - b : null; };
  const d30i = delta('idx', 30);
  if (index != null && d30i != null) {
    if (d30i <= -10) out.notes.unshift(`週期指數 30 天下降 ${Math.abs(d30i).toFixed(0)} 點，市場明顯轉弱。`);
    else if (d30i >= 10) out.notes.unshift(`週期指數 30 天上升 ${d30i.toFixed(0)} 點，市場明顯升溫。`);
  }
  out.notes = out.notes.filter(Boolean);
  out.deltas = { idx7: delta('idx', 7), idx30: d30i, cbs7: delta('cbs', 7), cts7: delta('cts', 7), cbs30: delta('cbs', 30), cts30: delta('cts', 30) };
  out.plan = plan;
  out.ledger = plan.ledger;
  return out;
}

// 趨勢保護：前 lookback 天內曾過熱，之後價格連續跌破長期均線 → 分段減倉
export function trendState(config, rows) {
  const T = config.trend; const last = rows[rows.length - 1];
  if (!T || !last || last.ma50w == null || last.price == null) return { ma: last?.ma50w ?? null, price: last?.price ?? null };
  let below = 0;
  for (let i = rows.length - 1; i >= 0 && rows[i].ma50w != null && rows[i].price < rows[i].ma50w; i--) below++;
  // 過熱必須發生在跌破之前的 lookback 天內
  const end = rows.length - 1 - below;
  let armedBy = null;
  for (let i = Math.max(0, end - T.lookback); i <= end; i++) {
    const r = rows[i];
    if ((r.idx ?? 0) >= T.armIndex) { armedBy = `週期指數 ${Math.round(r.idx)}，${r.date}`; }
    else if ((r.cts ?? 0) >= T.armCts) { armedBy = `CTS ${r.cts} 分，${r.date}`; }
  }
  const armed = !!armedBy;
  const done = armed ? T.stages.filter(s => below >= s.days) : [];
  const stage = done.at(-1) || null;
  return { ma: last.ma50w, price: last.price, below, armed, armedBy, stage, next: armed ? T.stages.find(s => below < s.days && below >= 1) || null : null,
    cum: done.reduce((a, s) => a + s.pct, 0) };
}

// ---------- 進出場訊號看板：不看「平台已經執行到第幾批」，只看今天各級條件是否成立 ----------
// 給進場時間不同的使用者：條件成立就顯示，各自依自己的倉位對照目標比例
// （「較第一批再跌 20%／30%」與批次間隔、暫停規則依個人進場價而定，不列入）
export function signalBoard(config, rows, { gap = 7 } = {}) {
  const LB = config.levels.cbs.filter(l => l.batch), LS = config.levels.cts.filter(l => l.batch);
  const n = rows.length, i = n - 1; if (!n) return { items: [], active: [], recent: [] };
  // 第四批另有「極端信號」路線（rows[].ext，每日快照記錄），和個人進場時間無關，所以也列入
  const exFrom = config.extremes?.replayFrom || null, exName = new Map((config.extremes?.cbs || []).map(x => [x.id, x.label]));
  const hasExt = (l, j) => l === LB.at(-1) && exFrom && rows[j].date >= exFrom && rows[j].ext?.length > 0;
  const buyOk = (l, j) => { const x = batchReady(l, rows, j); return x.ok ? (x.byScore ? 'score' : 'index') : hasExt(l, j) ? 'extreme' : null; };
  const sellOk = (l, j) => minLast(rows, j, 'cts', 3) >= l.min ? 'score' : null;
  // 依每天是否成立切出「訊號期間」；中斷不超過 gap 天視為同一段
  const episodes = f => { const eps = []; let cur = null;
    for (let j = 0; j < n; j++) { const v = f(j); if (!v) continue;
      if (cur && j - cur.endI <= gap) { cur.endI = j; cur.via.add(v); }
      else { cur = { startI: j, endI: j, via: new Set([v]) }; eps.push(cur); } }
    return eps.map(e => ({ start: rows[e.startI].date, end: rows[e.endI].date, price: rows[e.startI].price, lastPrice: rows[e.endI].price, days: e.endI - e.startI + 1, via: [...e.via], ongoing: e.endI === i })); };
  const items = [];
  LB.forEach((l, k) => {
    const cf = l.batch.confirm || { n: 3, of: 3 }, ix = l.batch.index;
    const nS = countLast(rows, i, cf.of, r => (r.cbs ?? 0) >= l.min);
    const nI = ix ? countLast(rows, i, ix.of, r => r.idx != null && r.idx < ix.below && (ix.etfBelow == null || (r.etf30p != null && r.etf30p <= ix.etfBelow))) : null;
    const eps = episodes(j => buyOk(l, j)), now = buyOk(l, i);
    items.push({ side: 'buy', level: k + 1, name: l.name, label: l.batch.label, target: l.batch.target, active: !!now, via: now,
      since: now ? eps.at(-1).start : null, sincePrice: now ? eps.at(-1).price : null,
      progress: [`CBS ≥ ${l.min}：近 ${cf.of} 天 ${nS}/${cf.n} 天`, ...(ix ? [`週期指數 < ${ix.below}${ix.etfBelow != null ? `＋ETF 最低 ${ix.etfBelow}%` : ''}：近 ${ix.of} 天 ${nI}/${ix.n} 天`] : []),
        ...(l === LB.at(-1) && exFrom ? [`極端信號：${rows[i].ext?.length ? rows[i].ext.map(x => exName.get(x) || x).join('、') + ' 成立' : '今天沒有'}`] : [])],
      episodes: eps });
  });
  LS.forEach((l, k) => {
    let run = 0; for (let j = i; j >= 0 && (rows[j].cts ?? 0) >= l.min; j--) run++;
    const eps = episodes(j => sellOk(l, j)), now = sellOk(l, i);
    items.push({ side: 'sell', level: k + 1, name: l.name, label: l.batch.label, target: l.batch.target, active: !!now, via: now,
      since: now ? eps.at(-1).start : null, sincePrice: now ? eps.at(-1).price : null,
      progress: [`CTS ≥ ${l.min} 連續 3 天：目前連續 ${Math.min(run, 99)} 天`], episodes: eps });
  });
  // 趨勢保護（本身就與個人進場時間無關）
  const T = config.trend;
  if (T) {
    const tr = trendState(config, rows.slice(Math.max(0, i - 500)));
    items.push({ side: 'trend', level: 0, name: '趨勢保護', label: tr.stage ? tr.stage.label : '趨勢保護', target: tr.stage?.target ?? null, active: !!tr.stage, via: tr.stage ? 'trend' : null,
      since: tr.stage ? rows[i - tr.below + 1]?.date : null, sincePrice: tr.stage ? rows[i - tr.below + 1]?.price : null,
      progress: [tr.armed ? `曾過熱（${tr.armedBy}），跌破 ${T.maName} ${tr.below} 天` : `近 ${T.lookback} 天未過熱，未啟動`], episodes: [] });
  }
  const active = items.filter(x => x.active);
  const topBuy = active.filter(x => x.side === 'buy').at(-1) || null, topSell = active.filter(x => x.side === 'sell').at(-1) || null;
  // 本輪週期：抄底在「週期指數連續 30 天 ≥ 50」後重算；止盈在「連續 30 天 < 40」後重算（與倉位規則相同）
  const resetAt = f => { let c = 0, at = rows[0].date; for (let j = 0; j < n; j++) { c = f(rows[j]) ? c + 1 : 0; if (c === 30) at = rows[j].date; } return at; };
  const bReset = resetAt(r => (r.idx ?? 0) >= 50), sReset = resetAt(r => r.idx != null && r.idx < 40);
  const cyc = (side, from) => { const hit = items.filter(x => x.side === side && x.episodes.some(e => e.end >= from)).at(-1); if (!hit) return null; const e = hit.episodes.filter(e => e.end >= from)[0]; return { label: hit.label, target: hit.target, start: e.start, end: hit.episodes.filter(e => e.end >= from).at(-1).end, price: e.price, active: hit.active, from }; };
  const cycleBuy = cyc('buy', bReset), cycleSell = cyc('sell', sReset);
  // 近 30 天內出現過、目前已結束的訊號
  const cut = rows[Math.max(0, i - 30)].date;
  const recent = items.flatMap(x => x.episodes.filter(e => !e.ongoing && e.end >= cut).map(e => ({ side: x.side, label: x.label, target: x.target, ...e })));
  return { date: rows[i].date, items, active: active.map(x => ({ side: x.side, label: x.label, target: x.target, since: x.since, sincePrice: x.sincePrice, via: x.via })), topBuy: topBuy && { label: topBuy.label, target: topBuy.target, since: topBuy.since }, topSell: topSell && { label: topSell.label, target: topSell.target, since: topSell.since }, cycleBuy, cycleSell, recent };
}

// ---------- 指標持倉：依全部操作紀錄（回測起點至今）計算持倉均價與盈虧 ----------
// 起點以起始現貨比例買入；每一批補到／降到目標比例；套利池依年化複利。
// 均價用平均成本法：買入時加權平均，減倉時賣出部分按均價扣除，均價不變。
export function positionStats(config, rows, ledger) {
  if (!rows?.length) return null;
  const ev = new Map(); for (const l of ledger || []) (ev.get(l.date) || ev.set(l.date, []).get(l.date)).push(l);
  const apy = Math.pow(1 + (config.position?.poolApy ?? 8) / 100, 1 / 365), st = config.position?.start ?? 30;
  let btc = st / 100 / rows[0].price, cash = 1 - st / 100, cost = st / 100, realized = 0;
  for (const r of rows) {
    cash *= apy;
    for (const l of ev.get(r.date) || []) {
      const sp = btc * r.price, w = (sp + cash) * l.target / 100;
      if (l.type === 'buy' && sp < w) { const m = Math.min(cash, w - sp); btc += m / r.price; cash -= m; cost += m; }
      if (l.type === 'sell' && sp > w) { const m = sp - w, q = m / r.price, avg = cost / btc; realized += m - q * avg; cost -= q * avg; btc -= q; cash += m; }
    }
  }
  const last = rows.at(-1), avg = cost / btc, total = btc * last.price + cash;
  return { date: last.date, price: last.price, avg: Math.round(avg), pnl: +((last.price / avg - 1) * 100).toFixed(1), spot: +(btc * last.price / total * 100).toFixed(1), multiple: +total.toFixed(3), from: rows[0].date, realizedPct: +(realized * 100).toFixed(1) };
}
