// ボス個人の貯金と、AIで稼いだお金の累計（思い出用）。AIは使わない。費用タブのいちばん下（ボスの希望）。
// ・貯金：personal_savings_log（ai-company/supabase/migrations/0028）。入れた＝プラス、使った＝マイナスの記録を足して残高にする
// ・AIで稼いだお金：全期間の収入（KDPのロイヤリティの目安＋A8・楽天＋side_ledger のほかの収入）。ledger.js と同じ数え方
// app.js の小さな道具を使う。関数の中でだけ使うので、app.js より先に読み込む。

const SAVINGS = [["monthly", "毎月の貯金"], ["emergency", "もしもの時の貯金"], ["free", "自由に使える貯金"]];

async function loadSavings() {
  const safe = async (q, label) => { try { return await rows(q, label); } catch { return null; } };
  const [log, kdp, a8, other] = await Promise.all([
    safe(db.from("personal_savings_log").select("id,account,amount_yen,entered_on,note,created_at").order("entered_on", { ascending: false }).order("created_at", { ascending: false }), "personal_savings_log"),
    safe(db.from("kdp_sales_snapshots").select("month,entered_on,royalty_usd").order("entered_on", { ascending: false }), "kdp_sales_snapshots"),
    safe(db.from("threads_a8_weekly").select("reward_yen,rakuten_reward_yen"), "threads_a8_weekly"),
    safe(db.from("side_ledger").select("kind,amount_yen").eq("kind", "income"), "side_ledger"),
  ]);
  return { ok: log !== null, log: log ?? [], kdp: kdp ?? [], a8: a8 ?? [], other: other ?? [] };
}

function earnedTotal() {
  const S = data.savings;
  const rate = Number(data.settings.usd_jpy) || 160;
  const seen = new Set();
  let kdp = 0;
  for (const s of S.kdp) { if (seen.has(s.month) || s.royalty_usd == null) continue; seen.add(s.month); kdp += Math.round(Number(s.royalty_usd) * rate); }
  const a8 = S.a8.reduce((a, w) => a + (w.reward_yen || 0) + (w.rakuten_reward_yen || 0), 0);
  return kdp + a8 + S.other.filter((r) => r.kind === "income").reduce((a, r) => a + r.amount_yen, 0);
}

function savingsCard() {
  if (!data.savings?.ok) return card("貯金", `<div class="empty">準備中です（データベースの更新待ち）</div>`);
  const S = data.savings;
  const bal = Object.fromEntries(SAVINGS.map(([k]) => [k, 0]));
  for (const r of S.log) bal[r.account] += Number(r.amount_yen);
  const total = Object.values(bal).reduce((a, b) => a + b, 0);
  const name = Object.fromEntries(SAVINGS);
  const md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8, 10))}`;
  const history = S.log.slice(0, 30).map((r) => `<div class="row"><span>${md(r.entered_on)} ${esc(name[r.account])}${r.note ? `<span class="muted small">（${esc(r.note)}）</span>` : ""}</span><span>${Number(r.amount_yen) > 0 ? "+" : "−"}${yen(Math.abs(Number(r.amount_yen)))}<button class="ghost del" data-del-saving="${esc(r.id)}" aria-label="削除">×</button></span></div>`).join("");
  const form = `<details class="item" id="savings-add"><summary>＋ 入れた・使ったを記録する</summary>
    <form class="form" data-form="savings-add">
      <label class="wide">どの貯金<select name="account">${SAVINGS.map(([k, l]) => `<option value="${k}">${l}</option>`).join("")}</select></label>
      <div class="grid">
        <label>入れた／使った<select name="dir"><option value="1">入れた</option><option value="-1">使った</option></select></label>
        <label>金額（円）<input name="yen" type="number" inputmode="numeric" min="1" step="1" required></label>
        <label>日付<input name="on" type="date" value="${jstDate(data.now)}" required></label>
      </div>
      <label class="wide">メモ（任意）<input name="note" maxlength="100" placeholder="例：はじめの金額・12月分"></label>
      <button type="submit">記録する</button><div class="form-msg small"></div></form></details>`;
  return card("貯金",
    `<div class="lbox sv-total"><div class="lbox-h">貯金の合計</div><div class="sv-num">${yen(total)}</div></div>` +
    SAVINGS.map(([k, l]) => `<div class="row"><span>${l}</span><span>${yen(bal[k])}</span></div>`).join("") +
    `<div class="lbox sv-earn"><div class="lbox-h">AIで稼いだお金（これまでの合計）</div><div class="sv-num pos">${yen(earnedTotal())}</div><div class="small muted">KDP・A8・楽天など、AIの事業の収入の合計（経費を引く前）</div></div>` +
    form +
    (history ? `<details class="item"><summary>記録（新しい順）</summary>${history}</details>` : ""));
}

document.addEventListener("submit", async (e) => {
  const form = e.target.closest('form[data-form="savings-add"]');
  if (!form) return;
  e.preventDefault();
  const msg = form.querySelector(".form-msg");
  const btn = form.querySelector("button[type=submit]");
  msg.classList.remove("error"); btn.disabled = true; msg.textContent = "保存中…";
  try {
    const amount = Number(form.elements.yen.value);
    if (!(amount > 0)) throw new Error("金額を入れてください");
    const { error } = await db.from("personal_savings_log").insert({
      account: form.elements.account.value, amount_yen: Math.round(amount) * Number(form.elements.dir.value),
      entered_on: form.elements.on.value, note: form.elements.note.value.trim(),
    });
    if (error) throw new Error(error.message);
    await refresh();
    const d = document.getElementById("savings-add");
    if (d) { d.open = true; d.scrollIntoView({ block: "center" }); d.querySelector(".form-msg").textContent = "記録しました"; }
  } catch (err) { msg.textContent = `保存できませんでした：${err.message}`; msg.classList.add("error"); btn.disabled = false; }
});

document.addEventListener("click", async (e) => {
  const b = e.target.closest("button[data-del-saving]");
  if (!b) return;
  e.preventDefault();
  if (!confirm("この記録を削除しますか？")) return;
  const { error } = await db.from("personal_savings_log").delete().eq("id", b.dataset.delSaving);
  if (error) alert(`削除できませんでした：${error.message}`); else await refresh();
});
