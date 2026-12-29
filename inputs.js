// ボスの数字の入力（本の売上・本の広告・A8・楽天）。AIは使わない（入力に費用はかからない）。
// 書ける表と欄はデータベース側で決めてある：ai-company/supabase/migrations/0024_owner_inputs.sql
// ・本の売上：KDPの画面の「今月の合計」を写す。同じ日に何回入れても上書き（1日1行）
// ・本の広告：週1回。入れなくても何も止まらない
// ・A8・楽天：LINEから送った場合と同じ行（threads_a8_weekly）を上書き。空の欄は今の値を消さない
// app.js の小さな道具（db・data・card・esc など）を使う。関数の中でだけ使うので、app.js より先に読み込む
// （app.js は読み込み直後に画面を描き始めるため、あとだとこのファイルの関数がまだない）。

// 国は「割合（%）」で入れる（KDPの画面に出ているのが割合のため）。一度入れた国は候補に出る
// 国はKDPの画面と同じく割合の多い順に並べる（データベース（jsonb）は国名の順を覚えないため、表示のたびに並べ直す）
// 「その他」はいつもいちばん下
const isOther = (k) => k.trim() === "その他";
// 同じ割合の国の順番：▲▼で並べた順をこの端末（ブラウザ）に覚えておき、毎回その順にする。
// 覚えていない国どうしは五十音順（いつも同じ並びになるように）
const ORDER_KEY = "kdp-country-order";
const savedOrder = () => { try { return JSON.parse(localStorage.getItem(ORDER_KEY)) || []; } catch { return []; } };
function rememberOrder(names) {
  const list = names.map((n) => n.trim()).filter(Boolean);
  const merged = [...new Set([...list, ...savedOrder().filter((n) => !list.includes(n))])];
  try { localStorage.setItem(ORDER_KEY, JSON.stringify(merged)); } catch { /* 覚えられなくても並べ替えはできる */ }
}
function tieOrder(a, b) {
  const o = savedOrder();
  const ia = o.indexOf(a.trim()), ib = o.indexOf(b.trim());
  if (ia !== ib) return (ia < 0 ? Infinity : ia) - (ib < 0 ? Infinity : ib);
  return a.localeCompare(b, "ja");
}
const byShare = (c) => Object.entries(c || {}).filter(([, v]) => Number(v) > 0).sort((a, b) => isOther(a[0]) - isOther(b[0]) || Number(b[1]) - Number(a[1]) || tieOrder(a[0], b[0]));
const shareText = (c) => byShare(c).map(([k, v]) => `${k} ${v}%`).join("・");
// auto：残りの割合が自動で入る行（はじめは一番下の行、「＋国を追加」したらその行）
function countryRow(name = "", pct = "", auto = false) {
  return `<div class="country-row${auto ? " auto" : ""}">
    <input name="country" list="kdp-countries" placeholder="国（例：イギリス）" value="${esc(name)}" autocomplete="off">
    <input name="pct" type="number" inputmode="decimal" min="0" max="100" step="0.1" placeholder="%" value="${esc(pct)}">
    <span class="muted">%</span>
    <button type="button" class="ghost move" data-dir="-1" aria-label="上へ">▲</button>
    <button type="button" class="ghost move" data-dir="1" aria-label="下へ">▼</button></div>`;
}

// 出版済みの本（何冊目・短い名前）。新しい本を出したらここに足す。本ごとの冊数は「今月の合計」と同じくKDPの画面から写す
const BOOKS = [
  [1, "旅行プランナー"], [2, "走行距離の記録帳"], [3, "車の整備記録帳"], [4, "子どもの旅日記"], [5, "桜の旅行プランナー"],
  [6, "食べ物の記録帳"], [7, "生きがいジャーナル"], [8, "家庭菜園プランナー（別名義）"], [9, "お絵かきロジック"], [10, "推理パズル（US）"], [11, "野鳥観察ジャーナル（別名義）"], [12, "韓国の旅行プランナー"], [13, "タイの旅行プランナー"], [14, "ベトナムの旅行プランナー"], [15, "オーランドの旅行プランナー"],
];
const booksText = (b) => Object.entries(b || {}).filter(([, v]) => Number(v) > 0).map(([k, v]) => `${k}冊目 ${v}`).join("・");

/** 先週（月曜はじまり）の月曜（日本時間） */
function lastMonday(now) {
  const d = new Date(`${jstDate(now)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7) - 7);
  return d.toISOString().slice(0, 10);
}
const plusDays = (date, n) => { const d = new Date(`${date}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const md2 = (date) => `${Number(date.slice(5, 7))}/${Number(date.slice(8, 10))}`;
const weekLabel = (mon) => `${md2(mon)}〜${md2(plusDays(mon, 6))}`;
const monthKey = (date) => `${date.slice(0, 7)}-01`;
const prevMonthKey = (month) => { const d = new Date(`${month}T00:00:00Z`); d.setUTCMonth(d.getUTCMonth() - 1); return d.toISOString().slice(0, 10); };
const blank = (v) => v === null || v === undefined;

async function loadInputs(now) {
  const since = jstDate(new Date(now.getTime() - 400 * 86400e3)); // 1日1行なので1年分でも少ない（昔の国も候補に出すため）
  const safe = async (q, label) => { try { return await rows(q, label); } catch { return null; } }; // 表がまだなくても他は見せる
  const [kdp, ads, a8] = await Promise.all([
    safe(db.from("kdp_sales_snapshots").select("entered_on,month,total,uk,us,other,royalty_usd,countries,books,entered_at").gte("entered_on", since).order("entered_on", { ascending: false }), "kdp_sales_snapshots"),
    safe(db.from("kdp_ads_weekly").select("week_start,spend_gbp,impressions,clicks,orders,entered_at").order("week_start", { ascending: false }).limit(12), "kdp_ads_weekly"),
    safe(db.from("threads_a8_weekly").select("week_start,clicks,confirmed,reward_yen,rakuten_confirmed,rakuten_reward_yen").order("week_start", { ascending: false }).limit(12), "threads_a8_weekly"),
  ]);
  return { kdp: kdp ?? [], ads: ads ?? [], a8: a8 ?? [], ok: kdp !== null };
}

function inputState() {
  const i = data.inputs || { kdp: [], ads: [], a8: [], ok: false };
  const today = jstDate(data.now);
  const month = monthKey(today);
  const ofMonth = (m) => i.kdp.filter((s) => s.month === m); // 新しい順
  const cur = ofMonth(month)[0] || null;
  const prevInMonth = ofMonth(month)[1] || null;
  const lastMonth = ofMonth(prevMonthKey(month))[0] || null;
  const latest = i.kdp[0] || null;
  const week = lastMonday(data.now);
  const a8 = i.a8.find((w) => w.week_start === week) || null;
  const daysSince = latest ? Math.round((new Date(`${today}T00:00:00Z`) - new Date(`${latest.entered_on}T00:00:00Z`)) / 86400e3) : null;
  return {
    i, today, month, cur, prevInMonth, lastMonth, latest, week, a8,
    a8Done: !blank(a8?.confirmed), rakutenDone: !blank(a8?.rakuten_confirmed),
    kdpDone: daysSince !== null && daysSince < 7,
    ad: i.ads.find((w) => w.week_start === week) || null,
  };
}

// ---------- ホームの「今週の入力」 ----------
function inputHomeCard() {
  if (!data.inputs?.ok) return "";
  const s = inputState();
  const tag = (done) => `<span class="pill ${done ? "tag-done" : "tag-wait"}">${done ? "済み" : "まだ"}</span>`;
  const left = [s.a8Done, s.rakutenDone, s.kdpDone].filter((x) => !x).length;
  const body =
    `<div class="item">${tag(s.a8Done)}A8（${weekLabel(s.week)}の週）</div>` +
    `<div class="item">${tag(s.rakutenDone)}楽天（${weekLabel(s.week)}の週）</div>` +
    `<div class="item">${tag(s.kdpDone)}本の売上${s.latest ? `<span class="muted small">（前回 ${md2(s.latest.entered_on)}）</span>` : ""}</div>` +
    `<div class="item"><span class="pill">任意</span>本の広告（${weekLabel(s.week)}の週）${s.ad ? `<span class="muted small">（入力済み）</span>` : ""}</div>` +
    `<a class="btn" href="#input">入力する</a>`;
  return `<section class="card"><h2>今週の入力${left ? `<span class="count">残り${left}件</span>` : `<span class="count">全部済み</span>`}</h2>${body}</section>`;
}

// ---------- KDPのページの「今月の売上」 ----------
function kdpProgressCard() {
  if (!data.inputs?.ok) return "";
  return card("今月の売上（ボスの入力）", kdpProgress(inputState()) + `<div class="small"><a class="link" href="#input">入力する →</a></div>`);
}
function kdpProgress(s) {
  const n = s.cur?.total ?? 0;
  const target = s.lastMonth ? s.lastMonth.total + 1 : null;
  const pct = target ? Math.min(100, (n / target) * 100) : 0;
  return `<div class="goal"><b>今月 ${n}冊</b>${target ? ` ／ 目標 ${target}冊以上（先月 ${s.lastMonth.total}冊）` : ""}</div>` +
    (target ? `<div class="bar"><div style="width:${pct}%"></div></div>` : "") +
    (n >= (target ?? Infinity) ? `<div class="small" style="color:var(--ok)">先月を超えました</div>` : "");
}

// ---------- 入力ページ ----------
function numField(name, label, value, { step = "1", required = false, placeholder = "" } = {}) {
  return `<label>${label}<input name="${name}" type="number" inputmode="decimal" min="0" step="${step}"${required ? " required" : ""}
    value="${blank(value) ? "" : esc(value)}"${placeholder ? ` placeholder="${esc(placeholder)}"` : ""}></label>`;
}

function viewInput() {
  if (!data.inputs?.ok) {
    return card("入力", `<div class="empty">入力の準備がまだです（データベースの更新待ち）。今までどおりLINEから送ってください。</div>`);
  }
  const s = inputState();
  const c = s.cur;
  const base = s.prevInMonth;
  const fmtSnap = (x) => `${x.total}冊${x.countries ? `（${shareText(x.countries)}）` : ""}${blank(x.royalty_usd) ? "" : `・$${Number(x.royalty_usd).toFixed(2)}`}${x.books ? `<br>本ごと：${booksText(x.books)}` : ""}`;
  const known = [...new Set(s.i.kdp.flatMap((x) => Object.keys(x.countries || {})))];
  // 前回の国と割合を最初から入れておく（変わったところだけ直す）
  const lastShare = (s.i.kdp.find((x) => x.countries) || {}).countries || {};
  const shown = byShare(lastShare);
  const rowsHtml = shown.length ? shown.map(([k, v], n) => countryRow(k, v, n === shown.length - 1)).join("") : countryRow("", "", true);
  const prevLine = c
    ? `<div class="prev">前回 ${md2(c.entered_on)} 入力：${fmtSnap(c)}${base ? `　→ その前（${md2(base.entered_on)}）から ${c.total - base.total >= 0 ? "+" : ""}${c.total - base.total}冊` : ""}</div>`
    : `<div class="prev">今月はまだ入力がありません</div>`;
  const kdp = `<form class="form" data-form="input-kdp">
    <div class="small muted">KDPの画面に出ている<b>今月の合計</b>をそのまま入れてください（同じ日に何回入れても上書き）</div>
    <div class="grid">
      ${numField("total", "今月の合計（冊）", c?.total, { required: true })}
      ${numField("royalty_usd", "ロイヤリティ（$・任意）", c?.royalty_usd, { step: "0.01" })}
    </div>
    <fieldset><legend>国（KDPの画面の割合）</legend>
      <div class="small muted">前回の割合が入っています。変わったところだけ直してください。<b>多い順に自動で並びます</b>。同じ割合の国は▲▼で並べた順を覚えて、次からもその順にします。新しい国は「＋国を追加」。いちばん下の国（追加した国）には残りの割合が自動で入ります</div>
      <div class="countries">${rowsHtml}</div>
      <div class="share-sum small"></div>
      <datalist id="kdp-countries">${known.map((k) => `<option value="${esc(k)}">`).join("")}</datalist>
      <div class="country-actions"><button type="button" class="ghost add-country">＋国を追加</button><button type="button" class="ghost sort-countries">多い順に並べ直す</button></div>
    </fieldset>
    <fieldset class="books"><legend>本ごと（今月の冊数）</legend>
      <div class="small muted">KDPの画面のタイトル別の冊数。売れた本だけ入れてください（空の本は0冊のあつかい）</div>
      <div class="grid">${BOOKS.map(([no, name]) => numField(`book_${no}`, `${no}. ${name}`, c?.books?.[no])).join("")}</div>
      <div class="book-sum small"></div>
    </fieldset>
    <button type="submit">本の売上を保存</button><div class="form-msg small"></div></form>`;

  const ad = s.ad || {};
  const adsForm = `<details class="item"><summary>開いて入力する（Amazon.co.uk・${weekLabel(s.week)}の週）</summary>
    <form class="form" data-form="input-ads" data-week="${s.week}">
      <div class="small muted">${weekLabel(s.week)}の週の数字。分かる欄だけで大丈夫です。スクショをさなに送ってもらう形でもOK</div>
      <div class="grid">
        ${numField("spend_gbp", "広告費（£）", ad.spend_gbp, { step: "0.01" })}
        ${numField("impressions", "表示回数", ad.impressions)}
        ${numField("clicks", "クリック", ad.clicks)}
        ${numField("orders", "広告から売れた冊数", ad.orders)}
      </div>
      <button type="submit">広告の数字を保存</button><div class="form-msg small"></div></form>
    ${s.i.ads.length ? `<div class="subhead">これまで</div>` + s.i.ads.slice(0, 6).map((w) => `<div class="row"><span>${weekLabel(w.week_start)}</span><span>${blank(w.spend_gbp) ? "-" : `£${Number(w.spend_gbp).toFixed(2)}`}・${w.clicks ?? "-"}クリック・${w.orders ?? "-"}冊</span></div>`).join("") : ""}
  </details>`;

  const a = s.a8 || {};
  const prevA8 = s.i.a8.find((w) => w.week_start === plusDays(s.week, -7));
  const a8Form = `<form class="form" data-form="input-a8" data-week="${s.week}">
    ${prevA8 ? `<div class="prev">その前の週：A8 ${prevA8.confirmed ?? "-"}件・${blank(prevA8.reward_yen) ? "-" : yen(prevA8.reward_yen)}・クリック ${prevA8.clicks ?? "-"}／楽天 ${prevA8.rakuten_confirmed ?? "-"}件・${blank(prevA8.rakuten_reward_yen) ? "-" : yen(prevA8.rakuten_reward_yen)}</div>` : ""}
    <fieldset><legend>A8</legend><div class="grid">
      ${numField("confirmed", "確定（件）", a.confirmed)}${numField("reward_yen", "報酬（円）", a.reward_yen)}${numField("clicks", "クリック", a.clicks)}
    </div></fieldset>
    <fieldset><legend>楽天アフィリエイト</legend><div class="grid">
      ${numField("rakuten_confirmed", "確定（件）", a.rakuten_confirmed)}${numField("rakuten_reward_yen", "報酬（円）", a.rakuten_reward_yen)}
    </div></fieldset>
    <div class="small muted">入れた欄だけ保存します（空の欄は今の値のまま）。0件のときは「0」を入れてください</div>
    <button type="submit">A8・楽天を保存</button><div class="form-msg small"></div></form>`;

  return card(`本の売上（${Number(s.month.slice(5, 7))}月）`, kdpProgress(s) + prevLine + kdp) +
    card("本の広告（週1回・入れなくても大丈夫）", adsForm) +
    card(`スマホ代ラボ（${weekLabel(s.week)}の週）`, a8Form);
}

// ---------- 保存 ----------
document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form || !form.dataset.form.startsWith("input-")) return;
  e.preventDefault();
  const msg = form.querySelector(".form-msg");
  const btn = form.querySelector("button");
  const n = (name) => { const x = form.elements[name]?.value?.trim(); return x === "" || x === undefined ? null : Number(x); };
  btn.disabled = true;
  msg.classList.remove("error");
  msg.textContent = "保存中…";
  try {
    let res;
    if (form.dataset.form === "input-kdp") {
      const total = n("total");
      if (total === null) throw new Error("今月の合計を入れてください");
      const countries = {};
      form.querySelectorAll(".country-row").forEach((r) => {
        const name = r.querySelector('[name="country"]').value.trim();
        const pct = r.querySelector('[name="pct"]').value.trim();
        if (!name && !pct) return;
        if (!name) throw new Error("国の名前が空の行があります");
        if (pct === "") throw new Error(`${name}の割合を入れてください`);
        if (Number(pct) === 0) return; // 0%の国は記録しない（候補には残るので、また売れたら選べる）
        countries[name] = Number(pct);
      });
      const sum = Object.values(countries).reduce((x, y) => x + y, 0);
      if (Object.keys(countries).length && Math.abs(sum - 100) > 1.5) throw new Error(`国の割合の合計が${Math.round(sum * 10) / 10}%です（100%になるように直してください）`);
      const books = {};
      for (const [no] of BOOKS) { const v = n(`book_${no}`); if (v) books[no] = v; }
      const bookSum = Object.values(books).reduce((x, y) => x + y, 0);
      if (bookSum && bookSum !== total) throw new Error(`本ごとの合計（${bookSum}冊）が今月の合計（${total}冊）と合いません`);
      const today = jstDate(new Date());
      res = await db.from("kdp_sales_snapshots").upsert({
        entered_on: today, month: monthKey(today), total, royalty_usd: n("royalty_usd"),
        countries: Object.keys(countries).length ? countries : null, books: bookSum ? books : null, entered_at: new Date().toISOString(),
      }, { onConflict: "entered_on" });
    } else if (form.dataset.form === "input-ads") {
      res = await db.from("kdp_ads_weekly").upsert({
        week_start: form.dataset.week, spend_gbp: n("spend_gbp"), impressions: n("impressions"), clicks: n("clicks"),
        orders: n("orders"), entered_at: new Date().toISOString(),
      }, { onConflict: "week_start" });
    } else {
      const row = { week_start: form.dataset.week };
      for (const k of ["confirmed", "reward_yen", "clicks", "rakuten_confirmed", "rakuten_reward_yen"]) if (n(k) !== null) row[k] = n(k);
      if (Object.keys(row).length === 1) throw new Error("数字が入っていません");
      res = await db.from("threads_a8_weekly").upsert(row, { onConflict: "week_start" });
    }
    if (res.error) throw new Error(res.error.message);
    await refresh();
    const again = document.querySelector(`form[data-form="${form.dataset.form}"] .form-msg`);
    showShareSum();
    showBookSum();
    if (again) { again.textContent = "保存しました"; again.closest("details")?.setAttribute("open", ""); again.scrollIntoView({ block: "center" }); }
  } catch (err) {
    msg.textContent = `保存できませんでした：${err.message}`;
    msg.classList.add("error");
    btn.disabled = false;
  }
});

// 割合の合計を表示（100%なら緑、ずれていればオレンジ）
function showShareSum() {
  const box = document.querySelector(".countries");
  const out = document.querySelector(".share-sum");
  if (!box || !out) return;
  const vals = [...box.querySelectorAll('[name="pct"]')].map((i) => i.value.trim()).filter((v) => v !== "");
  if (!vals.length) { out.textContent = ""; return; }
  const sum = Math.round(vals.reduce((x, v) => x + Number(v), 0) * 10) / 10;
  out.textContent = `合計 ${sum}%${Math.abs(sum - 100) <= 1.5 ? "" : "（100%になるように直してください）"}`;
  out.className = `share-sum small ${Math.abs(sum - 100) <= 1.5 ? "ok" : "off"}`;
}
// 「残りの行」（.auto）の割合は「100 − ほかの国の合計」を自動で入れる（その行を自分で直したら、それ以降は自動で変えない）
document.addEventListener("input", (e) => {
  const input = e.target.closest('.country-row [name="pct"]');
  if (!input) return;
  const box = input.closest(".countries");
  const all = [...box.querySelectorAll('[name="pct"]')];
  const autoRow = box.querySelector(".country-row.auto");
  if (autoRow && input.closest(".country-row") === autoRow) autoRow.classList.remove("auto");
  else if (autoRow && all.length >= 2) {
    const target = autoRow.querySelector('[name="pct"]');
    const others = all.filter((i) => i !== target).reduce((x, i) => x + (Number(i.value) || 0), 0);
    target.value = Math.max(0, Math.round((100 - others) * 10) / 10);
  }
  showShareSum();
});
// 割合の多い順に並べる（「その他」と割合が空の行はいちばん下・同じ割合なら今の順のまま）
function sortCountries(box) {
  const rowsNow = [...box.querySelectorAll(".country-row")];
  const val = (r) => { const v = r.querySelector('[name="pct"]').value.trim(); return v === "" ? -2 : isOther(r.querySelector('[name="country"]').value) ? -1 : Number(v); };
  const name = (r) => r.querySelector('[name="country"]').value;
  rowsNow.map((r, n) => [r, val(r), n]).sort((a, b) => b[1] - a[1] || tieOrder(name(a[0]), name(b[0])) || a[2] - b[2]).forEach(([r]) => box.appendChild(r));
}
// 割合を入れ終わったら（欄を離れたら）自動で並べ直す。▲▼で自分で並べたあとは、自動では動かさない
document.addEventListener("change", (e) => {
  const input = e.target.closest('.country-row [name="pct"]');
  if (!input) return;
  const box = input.closest(".countries");
  if (!box.dataset.manual) sortCountries(box);
});
document.addEventListener("click", (e) => {
  // ▲▼で1つ上・下と入れかえる
  const mv = e.target.closest(".country-row button.move");
  if (mv) {
    const row = mv.closest(".country-row");
    const box = row.closest(".countries");
    box.dataset.manual = "1";
    if (mv.dataset.dir === "-1" && row.previousElementSibling) box.insertBefore(row, row.previousElementSibling);
    if (mv.dataset.dir === "1" && row.nextElementSibling) box.insertBefore(row.nextElementSibling, row);
    rememberOrder([...box.querySelectorAll('[name="country"]')].map((i) => i.value)); // 次からも同じ割合ならこの順
    return;
  }
  // 「多い順に並べ直す」：自分で並べた順をやめて、多い順に戻す（以後また自動で並ぶ）
  const so = e.target.closest("button.sort-countries");
  if (so) {
    const box = so.closest("fieldset").querySelector(".countries");
    delete box.dataset.manual;
    sortCountries(box);
    return;
  }
  // 「＋国を追加」で行を増やす（追加した行がいちばん下＝残りが自動で入る行になる）
  const b = e.target.closest("button.add-country");
  if (!b) return;
  const box = b.closest("fieldset").querySelector(".countries");
  box.querySelectorAll(".country-row.auto").forEach((r) => r.classList.remove("auto"));
  box.insertAdjacentHTML("beforeend", countryRow("", "", true));
  box.querySelector(".country-row:last-child input").focus();
});

// 本ごとの冊数の合計を「今月の合計」と比べて表示（合っていれば緑、ずれていればオレンジ）
function showBookSum() {
  const form = document.querySelector('form[data-form="input-kdp"]');
  const out = form?.querySelector(".book-sum");
  if (!out) return;
  const vals = [...form.querySelectorAll('.books input[type="number"]')].map((i) => i.value.trim()).filter((v) => v !== "");
  if (!vals.length) { out.textContent = ""; return; }
  const sum = vals.reduce((x, v) => x + Number(v), 0);
  const total = Number(form.elements.total.value || 0);
  const ok = sum === total;
  out.textContent = `本ごとの合計 ${sum}冊${ok ? "（今月の合計と一致）" : `（今月の合計 ${total}冊と合いません）`}`;
  out.className = `book-sum small ${ok ? "ok" : "off"}`;
}
document.addEventListener("input", (e) => {
  if (e.target.closest('form[data-form="input-kdp"]') && (e.target.closest(".books") || e.target.name === "total")) showBookSum();
});
