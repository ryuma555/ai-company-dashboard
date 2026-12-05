// 副業の収支（確定申告の目安）。AIは使わない。表示するだけ（記録は制作担当のさなが、ボスのカードの明細どおりに入れる）。
// ・経費：side_ledger（ai-company/supabase/migrations/0026）。使った月で集計し、仕事で使った割合だけを経費にする
// ・収入：KDP は入力ページの「今月の合計」のロイヤリティ（ドル）を、設定の為替（usd_jpy）で円にした目安。A8・楽天は週ごとの報酬を月に足す
// ・会社員は、副業の所得（収入−経費）が年20万円をこえると確定申告が必要（住民税の申告は20万円以下でも別に必要）
// app.js の小さな道具（db・data・card・esc・yen など）を使う。関数の中でだけ使うので、app.js より先に読み込む。

const TAX_LINE = 200000;

async function loadLedger(now) {
  const year = jstDate(now).slice(0, 4);
  const safe = async (q, label) => { try { return await rows(q, label); } catch { return null; } };
  const [ledger, kdp, a8] = await Promise.all([
    safe(db.from("side_ledger").select("kind,used_month,paid_month,label,statement_name,amount_yen,business_pct,note").gte("used_month", `${year}-01-01`).lte("used_month", `${year}-12-01`).order("used_month").order("created_at"), "side_ledger"),
    safe(db.from("kdp_sales_snapshots").select("entered_on,month,total,royalty_usd").gte("month", `${year}-01-01`).order("entered_on", { ascending: false }), "kdp_sales_snapshots"),
    safe(db.from("threads_a8_weekly").select("week_start,reward_yen,rakuten_reward_yen").gte("week_start", `${year}-01-01`), "threads_a8_weekly"),
  ]);
  return { year, ok: ledger !== null, ledger: ledger ?? [], kdp: kdp ?? [], a8: a8 ?? [] };
}

function ledgerMonths() {
  const L = data.ledger;
  const rate = Number(data.settings.usd_jpy) || 160;
  const months = {};
  const m = (key) => (months[key] ??= { kdp: 0, kdpUsd: 0, a8: 0, other: 0, exp: 0, items: [] });
  // KDP：月ごとのいちばん新しい入力（今月の合計）のロイヤリティ
  const seen = new Set();
  for (const s of L.kdp) { if (seen.has(s.month) || s.royalty_usd == null) continue; seen.add(s.month); const x = m(s.month.slice(0, 7)); x.kdpUsd = Number(s.royalty_usd); x.kdp = Math.round(Number(s.royalty_usd) * rate); }
  for (const w of L.a8) m(w.week_start.slice(0, 7)).a8 += (w.reward_yen || 0) + (w.rakuten_reward_yen || 0);
  for (const e of L.ledger) {
    const x = m(e.used_month.slice(0, 7));
    if (e.kind === "income") x.other += e.amount_yen;
    else { const v = Math.round((e.amount_yen * e.business_pct) / 100); x.exp += v; x.items.push({ ...e, v }); }
  }
  return { rate, keys: Object.keys(months).sort(), months };
}

function ledgerCard() {
  if (!data.ledger?.ok) return card(`副業の収支（確定申告の目安）`, `<div class="empty">準備中です（データベースの更新待ち）</div>`);
  const { rate, keys, months } = ledgerMonths();
  const sum = (f) => keys.reduce((a, k) => a + f(months[k]), 0);
  const income = sum((x) => x.kdp + x.a8 + x.other);
  const exp = sum((x) => x.exp);
  const profit = income - exp;
  const pct = Math.max(0, Math.min(100, (profit / TAX_LINE) * 100));
  const status = profit > TAX_LINE
    ? `<div class="status bad"><b>今年の所得が20万円をこえました</b>確定申告が必要です（翌年2/16〜3/15ごろ）。入金の記録と領収書を残しておきましょう</div>`
    : `<div class="status ok"><b>確定申告のライン（所得20万円）まで、あと${yen(TAX_LINE - Math.max(0, profit))}</b>住民税の申告は、20万円以下でも別に必要です（市区町村へ）</div>`;
  const md = (k) => `${Number(k.slice(5, 7))}月`;
  const table = `<table class="mtable"><tr><th></th><th>収入</th><th>経費</th><th>所得</th></tr>${keys.map((k) => { const x = months[k]; const inc = x.kdp + x.a8 + x.other; return `<tr><td>${md(k)}</td><td>${yen(inc)}</td><td>${yen(x.exp)}</td><td>${inc - x.exp < 0 ? "−" : ""}${yen(Math.abs(inc - x.exp))}</td></tr>`; }).join("")}
    <tr><td><b>合計</b></td><td><b>${yen(income)}</b></td><td><b>${yen(exp)}</b></td><td><b>${profit < 0 ? "−" : ""}${yen(Math.abs(profit))}</b></td></tr></table>`;
  const detail = keys.filter((k) => months[k].items.length || months[k].kdp || months[k].a8 || months[k].other).map((k) => {
    const x = months[k];
    const inc = [x.kdp ? `<div class="row"><span>KDPのロイヤリティ（$${x.kdpUsd.toFixed(2)}・目安）</span><span>${yen(x.kdp)}</span></div>` : "", x.a8 ? `<div class="row"><span>A8・楽天</span><span>${yen(x.a8)}</span></div>` : "", x.other ? `<div class="row"><span>そのほかの収入</span><span>${yen(x.other)}</span></div>` : ""].join("");
    const ex = x.items.map((e) => `<div class="row"><span>${esc(e.label)}<span class="muted small">（明細：${esc(e.statement_name || "-")}${e.paid_month ? `・${Number(e.paid_month.slice(5, 7))}月引き落とし` : ""}${e.business_pct < 100 ? `・仕事${e.business_pct}%` : ""}）</span></span><span>${yen(e.v)}</span></div>`).join("");
    return `<details class="item"><summary>${md(k)}：収入 ${yen(x.kdp + x.a8 + x.other)}・経費 ${yen(x.exp)}（${x.items.length}件）</summary>${inc ? `<div class="subhead">収入</div>${inc}` : ""}${ex ? `<div class="subhead">経費</div>${ex}` : ""}</details>`;
  }).join("");
  return card(`副業の収支（${data.ledger.year}年・確定申告の目安）`,
    status +
    `<div class="row"><span>今年の所得（収入−経費）</span><span>${profit < 0 ? "−" : ""}${yen(Math.abs(profit))}</span></div>
     <div class="bar ${profit > TAX_LINE ? "bad" : profit > TAX_LINE * 0.7 ? "warn" : ""}"><div style="width:${pct}%"></div></div>` +
    table + detail +
    `<div class="small muted">KDP はドルを1ドル${rate}円で円にした目安です（実際の入金額とは少しずれます）。経費はボスのカードの明細どおりに記録しています（AI会社の使用料の記録とは二重に数えません）。これは目安なので、申告するときは入金の記録と領収書で確認してください。</div>`);
}
