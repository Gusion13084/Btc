// 交易所淨流量異常值保護（暫行，2026-12-13 使用者核准；複查日 2027-01-10）
// 任一天 |淨流量| ≥ 前一天交易所存量的 5%，視為「疑似錢包歸類變動」（Coin Metrics 依地址標籤計算，
// 交易所或託管機構整理錢包、標籤更新時會出現帳面上的大量流入流出）。之後 7 天：
// 交易所群組投「中性（數據待確認）」、網站與 report-data 顯示警示、日報不引用交易所 7 日淨流量，regime-log 加 flag。
// 複查：Coin Metrics 是否修正數據、存量是否回到原水準；14 天內證實是真實流出就撤回這條保護。
export const EX_GUARD = { pct: 5, days: 7, review: '2027-01-10' };
const D = 864e5;
const addDays = (d, n) => new Date(Date.parse(d + 'T00:00:00Z') + n * D).toISOString().slice(0, 10);
const valueAt = (ser, d) => { let v = null; for (const [x, y] of ser) { if (x > d) break; v = y; } return v; };

// exNet、exSply：[[date, value]]，日期遞增。today：判斷保護是否仍有效的日期（YYYY-MM-DD）
// 回傳 { active, until, spikes: [{ date, net, pct }] }；spikes 只列近 30 天內的異常日
export function exGuard(exNet = [], exSply = [], today) {
  const from = addDays(today, -30);
  const spikes = [];
  for (const [d, net] of exNet) {
    if (d < from || d > today || net == null) continue;
    const prev = valueAt(exSply, addDays(d, -1));
    if (!prev) continue;
    const pct = net / prev * 100;
    if (Math.abs(pct) >= EX_GUARD.pct) spikes.push({ date: d, net: Math.round(net), pct: +pct.toFixed(2) });
  }
  const until = spikes.length ? addDays(spikes.at(-1).date, EX_GUARD.days) : null;
  const active = !!until && today <= until;
  return { active, until, spikes, review: EX_GUARD.review };
}

// 給網站與日報看的一句話
export function exGuardText(g) {
  if (!g?.active) return null;
  const ds = g.spikes.map(s => s.date.slice(5)).join('、');
  return `交易所數據疑似錢包歸類變動：${ds} 單日淨流量超過前一天交易所存量 ${EX_GUARD.pct}%（不是正常的資金進出）。到 ${g.until.slice(5)}（含）為止，交易所群組投中性，交易所 7 日淨流量與存量暫不作為判斷理由（數據待確認）。`;
}
