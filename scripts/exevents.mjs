// 交易所大額移動事件（2026-12-20 使用者核准，取代 2026-12-13 的「單日 5%、之後 7 天投中性」保護）
// 觀察方式：大額移動在當下就是該注意的訊號，是不是交易所搬錢包往往事後才看得出來，所以不再遮住。
// - 任一天 |交易所淨流量| ≥ 前一天交易所存量的 EX_EVENT.pct%，記為一個事件
// - 交易所群組照數據正常投票；事件後 EX_EVENT.recentDays 天內，網站、日報數據列為觀察項，寫出兩種解讀，regime-log 加 flag ex_event
// - 每個事件追蹤之後 1、7、30 天的價格走勢，以及交易所存量回復了多少（回復 100% = 存量回到事件前一天的水準），寫進 data/ex-events.json
// - 歷史樣本從 EX_EVENT.since 起算（更早的交易所數據太稀疏）
export const EX_EVENT = { pct: 2, recentDays: 7, since: '2016-01-01' };
const D = 864e5;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);
const valueAt = (ser, d) => { let v = null; for (const [x, y] of ser) { if (x > d) break; v = y; } return v; };
const exactAt = (m, d) => (m.has(d) ? m.get(d) : null);
const r = (v, n = 1) => v == null || !Number.isFinite(v) ? null : +v.toFixed(n);
const avg = a => a.length ? a.reduce((s, x) => s + x, 0) / a.length : null;

// exNet、exSply、price：[[date, value]]，日期遞增。today：今天（YYYY-MM-DD）
export function exEvents(exNet = [], exSply = [], today, price = []) {
  const S = new Map(exSply), P = new Map(price);
  const events = [];
  for (const [d, net] of exNet) {
    if (d < EX_EVENT.since || d > today || net == null) continue;
    const s0 = valueAt(exSply, addDays(d, -1)); if (!s0) continue;
    const pct = net / s0 * 100; if (Math.abs(pct) < EX_EVENT.pct) continue;
    const s1 = exactAt(S, d) ?? valueAt(exSply, d), p0 = exactAt(P, d) ?? valueAt(price, d);
    const fwd = n => { const t = addDays(d, n); if (t > today) return {}; const p = exactAt(P, t), s = exactAt(S, t);
      return { ret: p && p0 ? r((p / p0 - 1) * 100) : null, back: s != null && s1 != null && s1 !== s0 ? r((s - s1) / (s0 - s1) * 100, 0) : null }; };
    const f1 = fwd(1), f7 = fwd(7), f30 = fwd(30);
    events.push({ date: d, dir: net < 0 ? '流出' : '流入', net: Math.round(net), pct: r(pct, 2), price: p0 ?? null,
      ret1: f1.ret ?? null, ret7: f7.ret ?? null, ret30: f30.ret ?? null, back7: f7.back ?? null, back30: f30.back ?? null });
  }
  const recent = events.filter(e => e.date >= addDays(today, -EX_EVENT.recentDays));
  const done = k => events.filter(e => e[k] != null && !recent.includes(e));
  const stat = (list, k) => ({ n: list.length, avg: r(avg(list.map(e => e[k]))), up: list.length ? r(list.filter(e => e[k] > 0).length / list.length * 100, 0) : null });
  const stats = {};
  for (const dir of ['流出', '流入']) {
    const s7 = done('ret7').filter(e => e.dir === dir), s30 = done('ret30').filter(e => e.dir === dir);
    stats[dir] = { ret7: stat(s7, 'ret7'), ret30: stat(s30, 'ret30'), back30: r(avg(done('back30').filter(e => e.dir === dir).map(e => e.back30)), 0) };
  }
  return { active: recent.length > 0, recent, events, stats, rule: EX_EVENT };
}

// 給網站與日報看的觀察項（一段話）
export function exEventText(g) {
  if (!g?.active) return null;
  const list = g.recent.map(e => `${e.date.slice(5)} 淨${e.dir} ${Math.abs(e.net).toLocaleString('en-US')} BTC（存量 ${e.pct > 0 ? '+' : ''}${e.pct}%）`).join('、');
  const dirs = [...new Set(g.recent.map(e => e.dir))];
  const hist = dirs.map(dir => { const s = g.stats[dir]; return s.ret7.n ? `${EX_EVENT.since.slice(0, 4)} 年以來同類大額${dir} ${s.ret7.n} 次，之後 7 天平均 ${s.ret7.avg >= 0 ? '+' : ''}${s.ret7.avg}%（上漲 ${s.ret7.up}%）${s.ret30.n ? `、30 天平均 ${s.ret30.avg >= 0 ? '+' : ''}${s.ret30.avg}%` : ''}` : null; }).filter(Boolean).join('；');
  const old = (g.events || []).filter(e => e.ret7 != null && !g.recent.includes(e)), early = old.filter(e => e.date < '2018-01-01').length;
  return `觀察項：交易所大額移動 ${list}。兩種解讀都要寫：一是真實的資金移動（流出＝提幣、籌碼鎖定；流入＝準備賣出），二是交易所或託管機構整理錢包、地址標籤變動（帳面變化，不代表買賣）。交易所群組照數據正常投票，事件會追蹤之後 1、7、30 天走勢與存量是否回復來驗證。${hist ? `參考：${hist}（樣本少${early * 2 > old.length ? '，多數在 2016–17 年多頭期間' : ''}，僅供參考）。` : ''}`;
}
