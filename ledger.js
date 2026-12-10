// 副業の収支（確定申告の目安）。AIは使わない。
// ・経費：side_ledger（ai-company/supabase/migrations/0026・0027）。使った月で集計し、仕事で使った割合だけを経費にする。
//   ボスはここから追加・削除できる（登録済みの項目を選んで金額を入れる）。さなも明細どおりに記録する
// ・明細の写真：Storage の非公開の入れ物 ledger-receipts と side_receipts（月ごと）。見られるのはボスだけ
// ・収入：KDP は入力ページの「今月の合計」のロイヤリティ（ドル）を、設定の為替（usd_jpy）で円にした目安。A8・楽天は週ごとの報酬を月に足す
// ・入金：side_deposits（migrations/0030）。KDP・A8・楽天から実際に口座に入った日と円の金額。申告ではこちらを使う（収入の欄はドルの目安）
// ・会社員は、副業の所得（収入−経費）が年20万円をこえると確定申告が必要
// app.js の小さな道具（db・data・card・esc・yen など）を使う。関数の中でだけ使うので、app.js より先に読み込む。

const TAX_LINE = 200000;
const RECEIPTS = "ledger-receipts";

async function loadLedger(now) {
  const year = jstDate(now).slice(0, 4);
  const safe = async (q, label) => { try { return await rows(q, label); } catch { return null; } };
  const [ledger, kdp, a8, receipts, deposits] = await Promise.all([
    safe(db.from("side_ledger").select("id,kind,used_month,paid_month,label,statement_name,amount_yen,business_pct,note").gte("used_month", `${year}-01-01`).lte("used_month", `${year}-12-01`).order("used_month").order("created_at"), "side_ledger"),
    safe(db.from("kdp_sales_snapshots").select("entered_on,month,total,royalty_usd").gte("month", `${year}-01-01`).order("entered_on", { ascending: false }), "kdp_sales_snapshots"),
    safe(db.from("threads_a8_weekly").select("week_start,reward_yen,rakuten_reward_yen").gte("week_start", `${year}-01-01`), "threads_a8_weekly"),
    safe(db.from("side_receipts").select("id,month,path,name,created_at").gte("month", `${year}-01-01`).order("created_at"), "side_receipts"),
    safe(db.from("side_deposits").select("id,deposit_date,source,amount_yen,sales_month,note").gte("deposit_date", `${year}-01-01`).lte("deposit_date", `${year}-12-31`).order("deposit_date", { ascending: false }), "side_deposits"),
  ]);
  // 写真は1時間だけ見られる一時的なURLで表示する（公開URLは作らない）
  let urls = {};
  if (receipts?.length) {
    try {
      const { data: signed } = await db.storage.from(RECEIPTS).createSignedUrls(receipts.map((r) => r.path), 3600);
      for (const s of signed ?? []) if (s.signedUrl) urls[s.path] = s.signedUrl;
    } catch { /* 写真が出なくても他は見せる */ }
  }
  // 選べる項目：明細に出る名前（ボスが明細を見てそのまま選べるように・多く使った順）。
  // 登録するときは、さながつけた分かりやすい名前に自動で変える。同じ明細名で名前が2つ以上あるとき（ANTHROPIC など）は、
  // これまでの金額にいちばん近いほうの名前にする（選んだときに、どの名前で登録するかを画面に出す）
  const by = {};
  for (const e of ledger ?? []) {
    if (e.kind !== "expense" || !e.statement_name) continue;
    const st = (by[e.statement_name] ??= { statement: e.statement_name, n: 0, labels: {} });
    st.n++;
    (st.labels[e.label] ??= []).push(e.amount_yen);
  }
  const items = Object.values(by).sort((a, b) => b.n - a.n || a.statement.localeCompare(b.statement));
  return { year, ok: ledger !== null, ledger: ledger ?? [], kdp: kdp ?? [], a8: a8 ?? [], receipts: receipts ?? [], urls, items, receiptsOk: receipts !== null, deposits: deposits ?? [], depositsOk: deposits !== null };
}

function ledgerMonths() {
  const L = data.ledger;
  const rate = Number(data.settings.usd_jpy) || 160;
  const months = {};
  const m = (key) => (months[key] ??= { kdp: 0, kdpUsd: 0, a8: 0, other: 0, exp: 0, items: [], photos: [] });
  // KDP：月ごとのいちばん新しい入力（今月の合計）のロイヤリティ
  const seen = new Set();
  for (const s of L.kdp) { if (seen.has(s.month) || s.royalty_usd == null) continue; seen.add(s.month); const x = m(s.month.slice(0, 7)); x.kdpUsd = Number(s.royalty_usd); x.kdp = Math.round(Number(s.royalty_usd) * rate); }
  for (const w of L.a8) m(w.week_start.slice(0, 7)).a8 += (w.reward_yen || 0) + (w.rakuten_reward_yen || 0);
  for (const e of L.ledger) {
    const x = m(e.used_month.slice(0, 7));
    if (e.kind === "income") x.other += e.amount_yen;
    else { const v = Math.round((e.amount_yen * e.business_pct) / 100); x.exp += v; x.items.push({ ...e, v }); }
  }
  for (const r of L.receipts) m(r.month.slice(0, 7)).photos.push(r);
  return { rate, keys: Object.keys(months).sort(), months };
}

const signedYen = (v) => `${v < 0 ? "−" : ""}${yen(Math.abs(v))}`;

/** 今年・今月の小さなまとめ（収入・経費・所得） */
function ledgerBox(title, inc, exp, extra = "") {
  const p = inc - exp;
  return `<div class="lbox"><div class="lbox-h">${title}</div>
    <div class="row"><span>収入</span><span>${yen(inc)}</span></div>
    <div class="row"><span>経費</span><span>${yen(exp)}</span></div>
    <div class="row lbox-p"><span>所得</span><span class="${p < 0 ? "neg" : "pos"}">${signedYen(p)}</span></div>${extra}</div>`;
}

function ledgerCard() {
  if (!data.ledger?.ok) return card(`副業の収支（確定申告の目安）`, `<div class="empty">準備中です（データベースの更新待ち）</div>`);
  const L = data.ledger;
  const { rate, keys, months } = ledgerMonths();
  const sum = (f) => keys.reduce((a, k) => a + f(months[k]), 0);
  const income = sum((x) => x.kdp + x.a8 + x.other);
  const exp = sum((x) => x.exp);
  const profit = income - exp;
  const pct = Math.max(0, Math.min(100, (profit / TAX_LINE) * 100));
  const over = profit > TAX_LINE;
  const thisKey = jstDate(data.now).slice(0, 7);
  const cur = months[thisKey] || { kdp: 0, a8: 0, other: 0, exp: 0 };
  const md = (k) => `${Number(k.slice(5, 7))}月`;
  const line = `<div class="bar ${over ? "bad" : profit > TAX_LINE * 0.7 ? "warn" : ""}"><div style="width:${pct}%"></div></div>
    <div class="small muted">${over ? "所得20万円をこえました：確定申告が必要です" : `確定申告のライン（所得20万円）まで あと${yen(TAX_LINE - Math.max(0, profit))}`}</div>`;
  const summary = `<div class="lgrid">${ledgerBox("今年", income, exp, line)}${ledgerBox(`今月（${md(thisKey)}）`, cur.kdp + cur.a8 + cur.other, cur.exp)}</div>` +
    (over ? `<div class="status bad"><b>今年の所得が20万円をこえました</b>確定申告が必要です（翌年2/16〜3/15ごろ）。明細の写真と入金の記録を残しておきましょう</div>` : "");

  const table = `<table class="mtable"><tr><th></th><th>収入</th><th>経費</th><th>所得</th></tr>${keys.map((k) => { const x = months[k]; const inc = x.kdp + x.a8 + x.other; return `<tr><td>${md(k)}</td><td>${yen(inc)}</td><td>${yen(x.exp)}</td><td>${signedYen(inc - x.exp)}</td></tr>`; }).join("")}
    <tr><td><b>合計</b></td><td><b>${yen(income)}</b></td><td><b>${yen(exp)}</b></td><td><b>${signedYen(profit)}</b></td></tr></table>`;
  const detail = keys.slice().reverse().map((k) => {
    const x = months[k];
    const inc = [x.kdp ? `<div class="row"><span>KDPのロイヤリティ（$${x.kdpUsd.toFixed(2)}・目安）</span><span>${yen(x.kdp)}</span></div>` : "", x.a8 ? `<div class="row"><span>A8・楽天</span><span>${yen(x.a8)}</span></div>` : "", x.other ? `<div class="row"><span>そのほかの収入</span><span>${yen(x.other)}</span></div>` : ""].join("");
    const ex = x.items.map((e) => `<div class="row"><span>${esc(e.label)}<span class="muted small">（明細：${esc(e.statement_name || "-")}${e.paid_month ? `・${Number(e.paid_month.slice(5, 7))}月引き落とし` : ""}${e.business_pct < 100 ? `・仕事${e.business_pct}%` : ""}）</span></span><span>${yen(e.v)}<button class="ghost del" data-del-ledger="${esc(e.id)}" aria-label="削除">×</button></span></div>`).join("");
    // 写真・PDFは数が増えても邪魔にならないよう、ボタンだけ置いて、別の画面で一覧を見る（2026-12-10 ボスの希望）
    const ph = x.photos.length ? `<button type="button" class="ghost rc-open" data-open-receipts="${k}">📁 明細の写真・PDF（${x.photos.length}件）を見る ›</button>` : "";
    return `<details class="item"><summary>${md(k)}：収入 ${yen(x.kdp + x.a8 + x.other)}・経費 ${yen(x.exp)}（${x.items.length}件）</summary>${inc ? `<div class="subhead">収入</div>${inc}` : ""}${ex ? `<div class="subhead">経費</div>${ex}` : ""}${ph}</details>`;
  }).join("");

  // 経費を追加する（登録済みの項目を選んで、月と金額を入れる）
  const opts = L.items.map((it, i) => `<option value="${i}">${esc(it.statement)}</option>`).join("");
  const addForm = `<details class="item" id="ledger-add"><summary>＋ 経費を追加する</summary>
    <form class="form" data-form="ledger-add">
      <div class="grid">
        <label>使った月<input name="month" type="month" value="${thisKey}" required></label>
        <label>金額（円）<input name="yen" type="number" inputmode="numeric" min="1" step="1" required></label>
      </div>
      <label class="wide">明細に出る名前<select name="pick">${opts}<option value="new">＋ 新しい項目</option></select></label>
      <div class="small muted as-label"></div>
      <div class="grid new-item" hidden>
        <label>明細に出る名前<input name="statement" maxlength="60" placeholder="例：ANTHROPIC"></label>
        <label>何の支払いか（分かれば）<input name="label" maxlength="60" placeholder="例：Claude Pro の月額"></label>
      </div>
      <button type="submit">経費を追加</button><div class="form-msg small"></div></form></details>`;
  // 明細の写真を保管する（月ごと）
  const photoForm = L.receiptsOk ? `<details class="item" id="ledger-photo"><summary>＋ 明細の写真・PDFを保管する</summary>
    <form class="form" data-form="ledger-photo">
      <div class="small muted">カードの明細のスクショや、領収書のメールをPDFにしたものを、月ごとに保管します（見られるのはボスだけ）。Googleドライブに入れた分は、さなが月末にここへコピーします。カード番号が写っていたら、切り取ってから入れてください</div>
      <div class="grid"><label>何月の分<input name="month" type="month" value="${thisKey}" required></label></div>
      <label class="wide">写真・PDF（いくつでも）<input name="files" type="file" accept="image/*,application/pdf,.pdf" multiple required></label>
      <button type="submit">保管する</button><div class="form-msg small"></div></form></details>` : "";

  // 実際の入金（申告用の記録）
  const DEP_SOURCES = ["KDP", "A8", "楽天", "その他"];
  const dep = L.deposits;
  const depTotal = dep.reduce((a, d) => a + d.amount_yen, 0);
  const depBy = DEP_SOURCES.map((s) => [s, dep.filter((d) => d.source === s).reduce((a, d) => a + d.amount_yen, 0)]).filter(([, v]) => v > 0);
  const depList = dep.map((d) => `<div class="row"><span>${Number(d.deposit_date.slice(5, 7))}/${Number(d.deposit_date.slice(8, 10))} ${esc(d.source)}<span class="muted small">${d.sales_month ? `（${Number(d.sales_month.slice(5, 7))}月の売上分）` : ""}${d.note ? `・${esc(d.note)}` : ""}</span></span><span>${yen(d.amount_yen)}<button class="ghost del" data-del-deposit="${esc(d.id)}" aria-label="削除">×</button></span></div>`).join("");
  const depForm = `<form class="form" data-form="ledger-deposit">
      <div class="grid">
        <label>入金日<input name="date" type="date" value="${jstDate(data.now)}" required></label>
        <label>入金額（円）<input name="yen" type="number" inputmode="numeric" min="1" step="1" required></label>
      </div>
      <div class="grid">
        <label>どこから<select name="source">${DEP_SOURCES.map((x) => `<option>${x}</option>`).join("")}</select></label>
        <label>何月の売上分（分かれば）<input name="sales" type="month"></label>
      </div>
      <label class="wide">メモ（任意）<input name="note" maxlength="100" placeholder="例：Amazon.co.uk の分"></label>
      <button type="submit">入金を記録</button><div class="form-msg small"></div></form>`;
  const depCard = L.depositsOk ? `<details class="item" id="ledger-deposit"><summary>💴 実際の入金（申告用）：今年 ${yen(depTotal)}（${dep.length}件）</summary>
    <div class="small muted">口座に実際に入った日と金額です。確定申告ではこちらを使います（上の「収入」はドルを円にした目安）。KDPの入金は、KDPの「支払い」のレポートか、銀行の入金で確かめられます</div>
    ${depBy.length ? `<div class="subhead">入金元ごと</div>${depBy.map(([s, v]) => `<div class="row"><span>${s}</span><span>${yen(v)}</span></div>`).join("")}` : ""}
    ${depList ? `<div class="subhead">入金の一覧</div>${depList}` : `<div class="empty small">まだ記録がありません</div>`}
    <div class="subhead">＋ 入金を記録する</div>${depForm}</details>` : "";

  return card(`副業の収支（${L.year}年）`,
    summary + depCard +
    `<details class="item"><summary>くわしく見る</summary>` + table + detail +
    `<div class="small muted">KDP はドルを1ドル${rate}円で円にした目安です（実際の入金額とは少しずれます）。経費はカードの明細どおりに記録しています（AI会社の使用料の記録とは二重に数えません）。これは目安なので、申告するときは明細の写真と入金の記録で確認してください。</div></details>` +
    addForm + photoForm);
}

/** 明細の名前と金額から、登録する分かりやすい名前を決める（金額がいちばん近い過去の記録の名前） */
function labelFor(item, amount) {
  const names = Object.entries(item.labels);
  if (names.length === 1 || !(amount > 0)) return names.sort((a, b) => b[1].length - a[1].length)[0][0];
  let best = names[0][0], diff = Infinity;
  for (const [name, yens] of names) for (const y of yens) { const d = Math.abs(y - amount); if (d < diff) { diff = d; best = name; } }
  return best;
}
// 選んだ項目と金額から、どの名前で登録するかを見せる。「新しい項目」なら名前の欄を出す
function showLedgerLabel(form) {
  const sel = form.elements.pick;
  const isNew = sel.value === "new";
  form.querySelector(".new-item").hidden = !isNew;
  const it = data.ledger.items[Number(sel.value)];
  form.querySelector(".as-label").textContent = isNew || !it ? "" : `「${labelFor(it, Number(form.elements.yen.value))}」として登録します`;
}
document.addEventListener("change", (e) => { const f = e.target.closest('form[data-form="ledger-add"]'); if (f) showLedgerLabel(f); });
document.addEventListener("input", (e) => { const f = e.target.closest('form[data-form="ledger-add"]'); if (f && e.target.name === "yen") showLedgerLabel(f); });
document.addEventListener("toggle", (e) => { if (e.target.id === "ledger-add" && e.target.open) showLedgerLabel(e.target.querySelector("form")); }, true);

/** スマホの写真は大きいので、長い辺1600pxのJPEGに縮めてから保存する（保存の容量を節約） */
async function shrinkImage(file) {
  try {
    const img = await createImageBitmap(file);
    const s = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = document.createElement("canvas");
    c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((ok) => c.toBlob((b) => ok(b || file), "image/jpeg", 0.85));
  } catch { return file; }
}

async function ledgerReopen(id) {
  await refresh();
  const d = document.getElementById(id);
  if (d) { d.open = true; d.scrollIntoView({ block: "center" }); }
  return d;
}

document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form || !form.dataset.form.startsWith("ledger-")) return;
  e.preventDefault();
  const msg = form.querySelector(".form-msg");
  const btn = form.querySelector("button[type=submit]");
  msg.classList.remove("error");
  btn.disabled = true;
  msg.textContent = "保存中…";
  try {
    if (form.dataset.form === "ledger-deposit") {
      const date = form.elements.date.value, amount = Number(form.elements.yen.value), sales = form.elements.sales.value;
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("入金日を選んでください");
      if (!(amount > 0)) throw new Error("入金額を入れてください");
      const source = form.elements.source.value;
      const { error } = await db.from("side_deposits").insert({ deposit_date: date, source, amount_yen: Math.round(amount), sales_month: sales ? `${sales}-01` : null, note: form.elements.note.value.trim() });
      if (error) throw new Error(error.message);
      const d = await ledgerReopen("ledger-deposit");
      d?.querySelector(".form-msg")?.replaceChildren(`記録しました：${source} ${Math.round(amount).toLocaleString("ja-JP")}円`);
      return;
    }
    const month = form.elements.month.value;
    if (!/^\d{4}-\d{2}$/.test(month)) throw new Error("月を選んでください");
    if (form.dataset.form === "ledger-add") {
      const amount = Number(form.elements.yen.value);
      if (!(amount > 0)) throw new Error("金額を入れてください");
      let label, statement;
      if (form.elements.pick.value === "new") {
        statement = form.elements.statement.value.trim(); label = form.elements.label.value.trim() || statement;
        if (!statement) throw new Error("明細に出る名前を入れてください");
      } else {
        const it = data.ledger.items[Number(form.elements.pick.value)];
        statement = it.statement; label = labelFor(it, amount);
      }
      const { error } = await db.from("side_ledger").insert({ kind: "expense", used_month: `${month}-01`, label, statement_name: statement || "", amount_yen: Math.round(amount), business_pct: 100, note: "ダッシュボードから" });
      if (error) throw new Error(error.message);
      const d = await ledgerReopen("ledger-add");
      d?.querySelector(".form-msg")?.replaceChildren(`追加しました：${label} ${amount.toLocaleString("ja-JP")}円`);
    } else {
      const files = [...form.elements.files.files];
      if (!files.length) throw new Error("写真かPDFを選んでください");
      let n = 0;
      for (const f of files) {
        msg.textContent = `保存中…（${++n}/${files.length}）`;
        const pdf = f.type === "application/pdf" || /\.pdf$/i.test(f.name);
        const blob = pdf ? f : await shrinkImage(f);
        const path = `${month}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${pdf ? "pdf" : "jpg"}`;
        const up = await db.storage.from(RECEIPTS).upload(path, blob, { contentType: pdf ? "application/pdf" : "image/jpeg" });
        if (up.error) throw new Error(up.error.message);
        const { error } = await db.from("side_receipts").insert({ month: `${month}-01`, path, name: f.name.slice(0, 200) });
        if (error) throw new Error(error.message);
      }
      const d = await ledgerReopen("ledger-photo");
      d?.querySelector(".form-msg")?.replaceChildren(`${files.length}件を保管しました（「くわしく見る」の${Number(month.slice(5))}月に入っています）`);
    }
  } catch (err) {
    msg.textContent = `保存できませんでした：${err.message}`;
    msg.classList.add("error");
    btn.disabled = false;
  }
});

// 経費・写真の削除（間違えたとき）
document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-del-ledger], button[data-del-photo], button[data-del-deposit]");
  if (!b) return;
  e.preventDefault();
  if (!confirm(b.dataset.delDeposit ? "この入金の記録を削除しますか？" : b.dataset.delLedger ? "この経費を削除しますか？" : "この写真・PDFを削除しますか？")) return;
  try {
    if (b.dataset.delDeposit) {
      const { error } = await db.from("side_deposits").delete().eq("id", b.dataset.delDeposit);
      if (error) throw new Error(error.message);
    } else if (b.dataset.delLedger) {
      const { error } = await db.from("side_ledger").delete().eq("id", b.dataset.delLedger);
      if (error) throw new Error(error.message);
    } else {
      await db.storage.from(RECEIPTS).remove([b.dataset.path]);
      const { error } = await db.from("side_receipts").delete().eq("id", b.dataset.delPhoto);
      if (error) throw new Error(error.message);
    }
    await refresh();
    const v = document.getElementById("rc-view");
    if (v && !v.hidden) v.innerHTML = `<div class="rc-in">${receiptsView(v.dataset.key)}</div>`;
  } catch (err) { alert(`削除できませんでした：${err.message}`); }
});

// ---- 明細の写真・PDFの一覧（別の画面）
function receiptsView(key) {
  const L = data.ledger;
  const list = L.receipts.filter((r) => r.month.slice(0, 7) === key);
  const isPdf = (p) => /\.pdf$/i.test(p.path);
  const del = (p) => `<button class="ghost del" data-del-photo="${esc(p.id)}" data-path="${esc(p.path)}" aria-label="削除">×</button>`;
  const pdfs = list.filter(isPdf).sort((a, b) => (a.name || "").localeCompare(b.name || ""));
  const imgs = list.filter((p) => !isPdf(p));
  return `<div class="rc-head"><button type="button" class="ghost rc-close">‹ もどる</button><b>${Number(key.slice(5, 7))}月の明細（${list.length}件）</b></div>
    ${pdfs.length ? `<div class="subhead">PDF（${pdfs.length}件）</div>${pdfs.map((p) => `<div class="row pdf-row"><span>${L.urls[p.path] ? `<a href="${esc(L.urls[p.path])}" target="_blank" rel="noopener">📄 ${esc(p.name || p.path.split("/").pop())}</a>` : `📄 ${esc(p.name || "PDF")}`}</span><span>${del(p)}</span></div>`).join("")}` : ""}
    ${imgs.length ? `<div class="subhead">写真（${imgs.length}枚）</div><div class="photos">${imgs.map((p) => L.urls[p.path] ? `<span class="ph"><a href="${esc(L.urls[p.path])}" target="_blank" rel="noopener"><img src="${esc(L.urls[p.path])}" alt="明細の写真" loading="lazy"></a>${del(p)}</span>` : "").join("")}</div>` : ""}
    ${list.length ? "" : `<div class="empty">この月の写真・PDFはありません</div>`}`;
}
function openReceipts(key) {
  let v = document.getElementById("rc-view");
  if (!v) { v = document.createElement("div"); v.id = "rc-view"; v.className = "rc-view"; document.body.appendChild(v); }
  v.dataset.key = key;
  v.innerHTML = `<div class="rc-in">${receiptsView(key)}</div>`;
  v.hidden = false;
  document.body.classList.add("rc-lock");
}
function closeReceipts() { const v = document.getElementById("rc-view"); if (v) v.hidden = true; document.body.classList.remove("rc-lock"); }
document.addEventListener("click", (e) => {
  const o = e.target.closest("button[data-open-receipts]");
  if (o) { e.preventDefault(); openReceipts(o.dataset.openReceipts); return; }
  if (e.target.closest(".rc-close")) { e.preventDefault(); closeReceipts(); }
});
