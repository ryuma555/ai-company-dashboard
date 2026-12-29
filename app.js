// AI会社 ダッシュボード
// データベースの記録をそのまま表示するだけ。AIは呼ばない（表示に費用はかからない）。
// 書き換え・実行の機能は基本的にない（データベース側でも「読むだけ」の許可）。
// 例外：ガジェット無茶検証（TikTok）の「動画の数字」と「点数・ひとこと・投稿日時」だけは、ボスがここから入力できる
// （データベース側で、ログインしたボスが決めた表の決めた欄にだけ書けるようにしてある：ai-company/supabase/migrations/0023）。
// 例外2：本の売上・本の広告・A8・楽天の数字も、ボスがここ（#input）から入力できる（inputs.js・migrations/0024）。
// 費用タブの「副業の収支（確定申告の目安）」は ledger.js（見るだけ。記録はさなが行う・migrations/0026）。

const db = supabase.createClient(window.DASHBOARD_CONFIG.supabaseUrl, window.DASHBOARD_CONFIG.publishableKey, {
  auth: { persistSession: true, autoRefreshToken: true },
});

// ---------- 小さな道具 ----------
const $ = (s) => document.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const yen = (n) => `¥${Math.round(n).toLocaleString("ja-JP")}`;
const JST = 9 * 3600e3;
const jstDate = (d) => new Date(d.getTime() + JST).toISOString().slice(0, 10);
const jstDayStart = (d) => new Date(`${jstDate(d)}T00:00:00+09:00`);
const jstMonthStart = (d) => new Date(`${jstDate(d).slice(0, 7)}-01T00:00:00+09:00`);
const fmt = (iso) => {
  if (!iso) return "";
  const d = new Date(iso);
  const s = new Date(d.getTime() + JST).toISOString();
  return `${Number(s.slice(5, 7))}/${Number(s.slice(8, 10))} ${s.slice(11, 16)}`;
};
const md = (text) => DOMPurify.sanitize(marked.parse(String(text ?? "")));

const DEPT_FALLBACK = { analysis: "分析部門", planning: "企画部門" };
const TASK_STATUS = { queued: "未着手", running: "実行中", done: "完了", failed: "失敗", blocked: "中断", cancelled: "中止" };
const INSTR_STATUS = { new: "未処理", applied: "反映済み", needs_clarification: "確認待ち" };
const PURPOSE = {
  ceo_plan: "CEOの計画", dept_task: "部門の仕事", dept_research: "検索ありの調査", morning_narrative: "朝の報告",
  weekly_review: "週の振り返り", search_test: "検索の試験",
  threads_draft: "投稿の下書き", threads_qa: "投稿のチェック",
};
const BIZ_LABEL = { kdp: "KDP", threads: "スマホ代ラボ", company: "全社（CEO・報告）" };
const DRAFT_STATUS = {
  draft: "下書き", qa_failed: "チェック不合格（お休み）", ready: "承認待ち", approved: "承認済み", rejected: "書き直し済み",
  posted: "投稿済み", skipped: "見送り", failed: "投稿失敗",
};
const SLOT = { noon: "お昼 12:30", night: "夜 21:00" };
// 定期実行の時刻（日本時間）。supabase/migrations/0005_scheduler.sql と同じ
const SCHEDULE = [
  ["07:41", "朝の報告"], ["09:04", "CEOの計画"], ["11:04", "定期処理"], ["14:04", "定期処理"],
  ["17:04", "定期処理"], ["20:04", "定期処理"], ["23:04", "定期処理"],
];

async function rows(query, label) {
  const { data, error } = await query;
  if (error) throw new Error(`${label}: ${error.message}`);
  return data ?? [];
}

/** 1000件を超えても全部読む */
async function allRows(make, label) {
  const out = [];
  for (let from = 0; ; from += 1000) {
    const page = await rows(make().range(from, from + 999), label);
    out.push(...page);
    if (page.length < 1000) return out;
  }
}

// ---------- データの読み込み ----------
let data = null;

async function load() {
  const now = new Date();
  const since = new Date(Math.min(jstMonthStart(now).getTime(), now.getTime() - 14 * 86400e3));
  const [settingsRows, state, usage, depts, openTasks, recentTasks, proposals, approvals, questions, instructions,
    notifications, artifacts, reports, decisions, businesses, policies] = await Promise.all([
    rows(db.from("settings").select("key,value"), "settings"),
    rows(db.from("system_state").select("key,value,updated_at"), "system_state"),
    allRows(() => db.from("llm_usage").select("created_at,purpose,cost_yen,ok,web_searches,business_key").gte("created_at", since.toISOString()).order("created_at"), "llm_usage"),
    rows(db.from("departments").select("key,name,business_key"), "departments"),
    rows(db.from("tasks").select("id,department_key,title,status,created_at,started_at,finished_at,last_error").in("status", ["queued", "running"]).order("created_at"), "tasks"),
    rows(db.from("tasks").select("id,department_key,title,status,created_at,finished_at,last_error").order("created_at", { ascending: false }).limit(60), "tasks"),
    rows(db.from("action_proposals").select("id,description,category,status,created_at").eq("status", "awaiting_owner"), "action_proposals"),
    rows(db.from("approvals").select("id,proposal_id,status,expires_at").eq("status", "pending"), "approvals"),
    rows(db.from("owner_questions").select("id,body,created_at").eq("status", "open").order("created_at"), "owner_questions"),
    rows(db.from("owner_instructions").select("id,body,status,ceo_interpretation,created_at,processed_at").order("created_at", { ascending: false }).limit(30), "owner_instructions"),
    rows(db.from("notifications").select("id,kind,body,delivered,reported,created_at").order("created_at", { ascending: false }).limit(30), "notifications"),
    rows(db.from("artifacts").select("id,task_id,title,created_at").order("created_at", { ascending: false }).limit(50), "artifacts"),
    rows(db.from("daily_reports").select("report_date,rendered,delivered_at,delivery_error").order("report_date", { ascending: false }).limit(14), "daily_reports"),
    rows(db.from("decisions").select("summary,rationale,created_at").order("created_at", { ascending: false }).limit(40), "decisions"),
    rows(db.from("businesses").select("name,description,kpi,status,key,monthly_budget_yen"), "businesses"),
    rows(db.from("policies").select("title,body,version,effective_from").is("effective_to", null).order("effective_from"), "policies"),
  ]);
  const expired = await rows(db.from("approvals").select("id,proposal_id,expires_at").eq("status", "expired")
    .gte("expires_at", new Date(now.getTime() - 7 * 86400e3).toISOString()).order("expires_at", { ascending: false }), "approvals.expired");
  const expiredProposals = expired.length
    ? await rows(db.from("action_proposals").select("id,description,category").in("id", expired.map((a) => a.proposal_id)), "action_proposals.expired")
    : [];
  let productionUpdates = [];
  try {
    productionUpdates = await rows(db.from("production_updates").select("body,created_at").order("created_at", { ascending: false }).limit(30), "production_updates");
  } catch { /* 表がまだなくても他は見せる */ }
  // スマホ代ラボ（Threads事業部）。表がまだなくても他は見せる
  let threads = { drafts: [], posted: [], metrics: [], facts: [], a8: [], changes: [] };
  try {
    const twoWeeks = jstDate(new Date(now.getTime() - 14 * 86400e3));
    const [drafts, facts, a8] = await Promise.all([
      rows(db.from("threads_drafts").select("id,for_date,slot,kind,body,link_url,status,qa_notes,image_url,posted_at,error,created_at").gte("for_date", twoWeeks).order("created_at", { ascending: false }), "threads_drafts"),
      rows(db.from("threads_price_facts").select("carrier,plan,item,value_text,note,source_url,checked_at,valid_from,valid_to,status").eq("status", "active").order("carrier"), "threads_price_facts"),
      rows(db.from("threads_a8_weekly").select("week_start,clicks,confirmed,reward_yen").order("week_start", { ascending: false }).limit(12), "threads_a8_weekly"),
    ]);
    const posted = drafts.filter((d) => d.status === "posted");
    const metrics = posted.length
      ? await rows(db.from("threads_metrics").select("draft_id,age_days,views,likes,replies,reposts,quotes,shares").in("draft_id", posted.map((d) => d.id)), "threads_metrics")
      : [];
    let changes = [];
    try { changes = await rows(db.from("threads_fact_changes").select("id,fact_id,status").eq("status", "pending"), "threads_fact_changes"); } catch { /* なくても他は見せる */ }
    threads = { drafts, posted, metrics, facts, a8, changes };
  } catch { /* 表示できなくても他は見せる */ }
  // ガジェット無茶検証（TikTok）。表がまだなくても他は見せる
  let mucha = { videos: [], metrics: [], ok: false };
  try {
    const videos = await rows(db.from("mucha_videos").select("id,no,title,product,hook,test_point,scenes,length_sec,bgm,remakes,cost_yen,made_on,posted_at,boss_score,boss_note,notes").order("no", { ascending: false }), "mucha_videos");
    const metrics = videos.length
      ? await rows(db.from("mucha_metrics").select("id,video_id,checkpoint,views,avg_watch_sec,completion_pct,likes,comments,saves,shares,new_followers,entered_at").in("video_id", videos.map((v) => v.id)), "mucha_metrics")
      : [];
    mucha = { videos, metrics, ok: true };
  } catch { /* 表示できなくても他は見せる */ }
  // 本の宣伝動画（YouTubeショート）。表がまだなくても他は見せる
  let promo = { videos: [], ok: false };
  try {
    const videos = await rows(db.from("promo_videos").select("id,no,title,kind,cost_yen,made_on,posted_at,url,views,views_at,notes").order("no", { ascending: false }), "promo_videos");
    promo = { videos, ok: true };
  } catch { /* 表示できなくても他は見せる */ }
  // 改善の記録表（2026-12-29〜）。表がまだなくても他は見せる
  let kaizen = { rows: [], ok: false };
  try {
    const r = await rows(db.from("improvement_log").select("id,logged_on,kind,area,title,observed,change,before_state,aim,metric,pass_rule,compare_with,check_on,status,result,lesson,confidence").order("logged_on", { ascending: false }), "improvement_log");
    kaizen = { rows: r, ok: true };
  } catch { /* 表示できなくても他は見せる */ }
  // ボスの数字の入力（inputs.js）。表がまだなくても他は見せる
  let inputs = null;
  try { inputs = await loadInputs(now); } catch { /* 表示できなくても他は見せる */ }
  // 副業の収支（ledger.js）。表がまだなくても他は見せる
  let ledger = null;
  try { ledger = await loadLedger(now); } catch { /* 表示できなくても他は見せる */ }
  // ボス個人の貯金とAIで稼いだお金の累計（savings.js）
  let savings = null;
  try { savings = await loadSavings(); } catch { /* 表示できなくても他は見せる */ }
  let scheduler = null;
  try {
    const { data: s } = await db.rpc("dashboard_scheduler");
    scheduler = s;
  } catch { /* 表示できなくても他は見せる */ }

  const settings = Object.fromEntries(settingsRows.map((r) => [r.key, Number(r.value)]));
  const st = Object.fromEntries(state.map((r) => [r.key, r.value]));
  const deptName = Object.fromEntries(depts.map((d) => [d.key, d.name]));
  const taskById = Object.fromEntries(recentTasks.map((t) => [t.id, t]));
  data = { now, settings, st, usage, deptName, taskById, openTasks, recentTasks, proposals, approvals, questions,
    instructions, notifications, artifacts, reports, decisions, businesses, policies, scheduler,
    productionUpdates, threads, mucha, promo, kaizen, inputs, ledger, savings,
    deptBiz: Object.fromEntries(depts.map((d) => [d.key, d.business_key || "kdp"])),
    expired: expired.map((a) => ({ a, p: expiredProposals.find((p) => p.id === a.proposal_id) })).filter((x) => x.p) };
  $("#updated").textContent = `最終更新 ${fmt(now.toISOString())}`;
}

const dept = (k) => data.deptName[k] ?? DEPT_FALLBACK[k] ?? k;
const spendSince = (t) => data.usage.filter((u) => new Date(u.created_at) >= t).reduce((a, u) => a + Number(u.cost_yen), 0);

// 予算（src/budget.ts と同じ考え方：上限は設定値（ボスが決めた最大20,000円まで）、AIに使えるのは (上限 − 固定費) × 停止ライン）
const ABSOLUTE_CAP = 20000;
function budget() {
  const s = data.settings;
  const cap = Math.min(s.monthly_cap_yen || 10000, ABSOLUTE_CAP);
  const monthLimit = (cap - (s.fixed_monthly_costs_yen || 0)) * (s.stop_ratio || 0.8);
  return { cap, monthLimit, dailyCap: s.daily_cap_yen || 400, usdJpy: s.usd_jpy || 160 };
}

/** 事業部ごとの今月の費用と上限（company＝全社） */
function bizCost(key) {
  const monthStart = jstMonthStart(data.now);
  const spent = data.usage.filter((u) => new Date(u.created_at) >= monthStart && (u.business_key || "company") === key).reduce((a, u) => a + Number(u.cost_yen), 0);
  const cap = key === "company" ? data.settings.company_budget_yen || 0 : data.businesses.find((b) => b.key === key)?.monthly_budget_yen || 0;
  return { spent, cap };
}
function bizBar(key) {
  const { spent, cap } = bizCost(key);
  const pct = cap ? Math.min(100, (spent / cap) * 100) : 0;
  const cls = cap && spent / cap >= 0.9 ? "bad" : cap && spent / cap >= 0.7 ? "warn" : "";
  return `<div class="row"><span>${esc(BIZ_LABEL[key] ?? key)}</span><span>${yen(spent)}${cap ? ` / ${yen(cap)}` : ""}</span></div>` +
    (cap ? `<div class="bar ${cls}"><div style="width:${pct}%"></div></div>` : "");
}

// Claude APIの残高（src/credit.ts と同じ計算）
function credit() {
  const rec = data.st.api_credit;
  if (!rec || !rec.base_at) return null;
  const { usdJpy } = budget();
  const topups = (rec.topups || []).reduce((a, t) => a + (Number(t.usd) || 0), 0);
  const remainingUsd = Number(rec.base_usd) + topups - spendSince(new Date(rec.base_at)) / usdJpy;
  const burnYen = Math.max(50, spendSince(new Date(data.now.getTime() - 3 * 86400e3)) / 3);
  const burnUsd = burnYen / usdJpy;
  const daysLeft = Math.max(0, remainingUsd) / burnUsd;
  return { remainingUsd, burnUsd, daysLeft, low: daysLeft < 7 };
}

function nextRun() {
  const now = data.now;
  for (let add = 0; add < 2; add++) {
    const day = jstDate(new Date(now.getTime() + add * 86400e3));
    for (const [hm, label] of SCHEDULE) {
      const t = new Date(`${day}T${hm}:00+09:00`);
      if (t > now) return { at: t, label };
    }
  }
  return null;
}

// ---------- 画面 ----------
function card(title, body, count) {
  return `<section class="card"><h2>${esc(title)}${count !== undefined ? `<span class="count">${count}件</span>` : ""}</h2>${body}</section>`;
}
const list = (items, render, empty = "なし") => (items.length ? items.map(render).join("") : `<div class="empty">${esc(empty)}</div>`);

function viewHome() {
  const now = data.now;
  const b = budget();
  const today = spendSince(jstDayStart(now));
  const month = spendSince(jstMonthStart(now));
  const c = credit();
  const paused = data.st.ai_paused_until && new Date(data.st.ai_paused_until) > now;
  const next = nextRun();
  const lastActivity = data.usage.length ? data.usage[data.usage.length - 1].created_at : null;

  // 要対応
  const pending = data.proposals.map((p) => ({ p, a: data.approvals.find((a) => a.proposal_id === p.id) })).filter((x) => x.a);
  // 「確認待ち」の指示は、CEOの質問（owner_questions）として別に出るので、ここでは未処理のものだけ
  const waitingInstr = data.instructions.filter((i) => i.status === "new");
  const undelivered = data.notifications.filter((n) => !n.delivered && !n.reported);
  const daysLeft = (iso) => (new Date(iso).getTime() - now.getTime()) / 86400e3;
  const approvalBody =
    `<div class="row"><span>承認待ち</span><span>${pending.length}件</span></div>` +
    pending.map(({ p, a }) => {
      const d = daysLeft(a.expires_at);
      const urgent = d <= 2;
      return `<div class="item"><span class="pill">${p.category === "B" ? "承認" : "判断"}</span>${esc(p.description)}
        <div class="meta${urgent ? " urgent" : ""}">${urgent ? `あと${Math.max(0, Math.ceil(d))}日で期限切れ（${fmt(a.expires_at)}）` : `期限 ${fmt(a.expires_at)}`}・LINEの「承認一覧」から操作できます</div></div>`;
    }).join("") +
    (data.expired.length
      ? `<div class="subhead">見逃して期限切れになったもの（直近7日）</div>` +
        data.expired.map(({ p, a }) => `<div class="item"><span class="pill">期限切れ</span>${esc(p.description)}
          <div class="meta">${fmt(a.expires_at)} に期限切れ・必要ならLINEでCEOに「もう一度提案して」と送ってください</div></div>`).join("")
      : `<div class="small muted">見逃して期限切れになったもの（直近7日）：なし</div>`);

  const todo =
    list(data.questions, (q) => `<div class="item"><span class="pill">質問</span>${esc(q.body)}<div class="meta">${fmt(q.created_at)}</div></div>`, "") +
    list(waitingInstr, (i) => `<div class="item"><span class="pill">${INSTR_STATUS[i.status]}</span>${esc(i.body.slice(0, 120))}${i.body.length > 120 ? "…" : ""}
      <div class="meta">${fmt(i.created_at)}${i.status === "new" ? "・次の定期処理でCEOが読みます" : ""}</div></div>`, "") +
    list(undelivered, (n) => `<div class="item"><span class="pill">未配信の通知</span>${esc(n.body.slice(0, 160))}<div class="meta">${fmt(n.created_at)}</div></div>`, "");
  const todoCount = data.questions.length + waitingInstr.length + undelivered.length;

  // 稼働状況
  let status;
  if (paused) {
    status = `<div class="status bad"><b>AIの処理を一時停止中</b>${esc(data.st.ai_paused_reason || "")}<br>再開予定：${fmt(data.st.ai_paused_until)}（LINEで「再開」と送るとすぐ再開）</div>`;
  } else if (today >= b.dailyCap * 0.85) {
    status = `<div class="status warn"><b>今日の費用の上限に近づいています</b>重い調査は明日0時以降に回ります（${yen(today)} / ${yen(b.dailyCap)}）</div>`;
  } else {
    status = `<div class="status ok"><b>動いています</b>止まる理由は見つかっていません</div>`;
  }
  if (c?.low) status += `<div class="status warn"><b>Claude APIの残高が少なくなっています</b>あと約${Math.floor(c.daysLeft)}日分（約$${c.remainingUsd.toFixed(2)}）。チャージしたらLINEで「チャージ 20」と送ってください</div>`;

  const runs = data.scheduler?.recent_runs ?? [];
  const lastRun = runs[0];
  const failedRuns = runs.filter((r) => r.status && r.status !== "succeeded");
  if (failedRuns.length) status += `<div class="status bad"><b>定期実行の起動に失敗した記録があります</b>${esc(failedRuns[0].jobname)}（${fmt(failedRuns[0].start_time)}）</div>`;

  const statusBody = status +
    `<div class="row"><span>最後にAIが動いた時刻</span><span>${lastActivity ? fmt(lastActivity) : "記録なし"}</span></div>` +
    `<div class="row"><span>最後の起動</span><span>${lastRun ? `${fmt(lastRun.start_time)}（${lastRun.status === "succeeded" ? "成功" : esc(lastRun.status)}）` : "不明"}</span></div>` +
    `<div class="row"><span>次の予定</span><span>${next ? `${fmt(next.at.toISOString())} ${next.label}` : "-"}</span></div>`;

  // 費用（要約）
  const pct = (v, max) => Math.min(100, (v / max) * 100);
  const cls = (v, max) => (v / max >= 0.9 ? "bad" : v / max >= 0.7 ? "warn" : "");
  const costBody =
    `<div class="row"><span>今日</span><span>${yen(today)} / ${yen(b.dailyCap)}</span></div>
     <div class="bar ${cls(today, b.dailyCap)}"><div style="width:${pct(today, b.dailyCap)}%"></div></div>
     <div class="row"><span>今月</span><span>${yen(month)} / ${yen(b.monthLimit)}</span></div>
     <div class="bar ${cls(month, b.monthLimit)}"><div style="width:${pct(month, b.monthLimit)}%"></div></div>` +
    (c ? `<div class="row"><span>Claude APIの残高（計算上）</span><span>約$${c.remainingUsd.toFixed(2)}（あと約${Math.floor(c.daysLeft)}日分）</span></div>` : "");

  // 事業部の様子（くわしくは各タブ）
  const kdpOpen = data.openTasks.filter((t) => (data.deptBiz[t.department_key] || "kdp") === "kdp");
  const todayDrafts = latestDrafts(jstDate(now));
  const sumahoLine = todayDrafts.length
    ? todayDrafts.map((d) => `${SLOT[d.slot]}：${DRAFT_STATUS[d.status] ?? d.status}`).join("／")
    : "今日の下書きはまだありません（毎朝5:00に作ります）";
  const divisions =
    `<div class="item"><a class="link" href="#biz/kdp">KDP →</a><div class="meta">進行中・未着手の仕事 ${kdpOpen.length}件</div></div>` +
    `<div class="item"><a class="link" href="#biz/sumaho">スマホ代ラボ →</a><div class="meta">${esc(publishMode())}・${esc(sumahoLine)}</div></div>` +
    `<div class="item"><a class="link" href="#biz/promo">本の宣伝動画（YouTube） →</a><div class="meta">${esc(promoLine())}</div></div>`;

  return (
    inputHomeCard() +
    card("承認", approvalBody) +
    card("要対応（質問・指示・通知）", todoCount ? todo : `<div class="empty">今、ボスがやることはありません</div>`, todoCount) +
    card("事業部", divisions) +
    kaizenHomeCard() +
    card("稼働状況", statusBody) +
    card("費用（AI・会社全体）", costBody + `<div class="small"><a class="link" href="#cost">事業部ごと・くわしく見る →</a></div>`)
  );
}

// ---------- オフィス（会社の見取り図） ----------
function viewOffice() {
  let office = "";
  try { office = window.renderOffice ? window.renderOffice(data) : ""; } catch (e) { console.error(e); }
  return office || card("オフィス", `<div class="empty">表示できませんでした</div>`);
}

// ---------- 事業（KDP・スマホ代ラボを切り替え） ----------
function viewBiz(sub = "kdp") {
  const seg = [["kdp", "KDP"], ["sumaho", "スマホ代ラボ"], ["promo", "宣伝動画"]];
  const nav = `<div class="segment">${seg.map(([k, l]) => `<a href="#biz/${k}" class="${k === sub ? "active" : ""}">${l}</a>`).join("")}</div>`;
  return nav + (sub === "sumaho" ? viewSumaho() : sub === "promo" ? viewPromo() : sub === "mucha" ? viewMucha() : viewKdp());
}

// ---------- 事業部：KDP ----------
const taskItem = (t) => `<div class="item"><span class="pill">${TASK_STATUS[t.status] ?? t.status}</span>${esc(t.title)}
  <div class="meta">${t.finished_at ? fmt(t.finished_at) : fmt(t.created_at)}・${esc(dept(t.department_key))}${t.last_error && t.status !== "done" ? `・${esc(t.last_error.slice(0, 100))}` : ""}</div></div>`;

function viewKdp() {
  const isKdp = (k) => (data.deptBiz[k] || "kdp") === "kdp";
  const biz = data.businesses.find((b) => b.key === "kdp");
  const open = data.openTasks.filter((t) => isKdp(t.department_key));
  const recent = data.recentTasks.filter((t) => isKdp(t.department_key) && t.status !== "queued" && t.status !== "running").slice(0, 15);
  const arts = data.artifacts.filter((a) => { const t = data.taskById[a.task_id]; return !t || isKdp(t.department_key); });
  return (
    (biz ? card("KDP（Amazonの本）", `<details class="item"><summary>事業の内容と目標</summary><pre class="report">${esc(biz.description)}\n\n目標：${esc(biz.kpi)}</pre></details>`) : "") +
    kdpProgressCard() +
    card("費用（今月）", bizBar("kdp")) +
    card("進行中・未着手の仕事", list(open, taskItem), open.length) +
    card("成果物", list(arts.slice(0, 20), (a) => {
      const t = data.taskById[a.task_id];
      return `<div class="item"><a class="link" href="#artifact/${a.id}">${esc(a.title)}</a>
        <div class="meta">${fmt(a.created_at)}${t ? `・${esc(dept(t.department_key))}` : ""}</div></div>`;
    }, "まだありません"), arts.length) +
    card("最近終わった仕事", list(recent, taskItem), recent.length)
  );
}

// ---------- 事業部：スマホ代ラボ（Threads） ----------
function publishMode() {
  return data.st.threads_publish_enabled === true ? "本番（承認した投稿を自動で投稿）" : "練習期間（承認しても投稿しない）";
}
/** その日の枠ごとの最新の下書き */
function latestDrafts(date) {
  const out = [];
  for (const slot of ["noon", "night"]) {
    const d = data.threads.drafts.filter((x) => x.for_date === date && x.slot === slot).sort((a, b) => b.created_at.localeCompare(a.created_at))[0];
    if (d) out.push(d);
  }
  return out;
}
function draftItem(d, withImage) {
  const m = data.threads.metrics.filter((x) => x.draft_id === d.id).sort((a, b) => b.age_days - a.age_days)[0];
  return `<details class="item"${withImage ? " open" : ""}><summary><span class="pill">${esc(DRAFT_STATUS[d.status] ?? d.status)}</span>${esc(d.for_date.slice(5).replace("-", "/"))} ${esc(SLOT[d.slot] ?? d.slot)}
      ${m ? `<span class="muted small">　表示 ${m.views}・いいね ${m.likes}・返信 ${m.replies}（${m.age_days}日後）</span>` : ""}</summary>
    ${withImage && d.image_url ? `<img class="thumb" src="${esc(d.image_url)}" alt="" loading="lazy">` : ""}
    <pre class="report">${esc(d.body)}${d.link_url ? `\n${esc(d.link_url)}` : ""}</pre>
    ${d.qa_notes ? `<div class="meta">チェックの指摘：${esc(d.qa_notes)}</div>` : ""}${d.error ? `<div class="meta urgent">${esc(d.error)}</div>` : ""}</details>`;
}

function viewSumaho() {
  const t = data.threads;
  const today = jstDate(data.now);
  const status = data.st.threads_publish_enabled === true
    ? `<div class="status ok"><b>本番</b>承認した投稿だけを、12:30と21:00に自動で投稿します</div>`
    : `<div class="status warn"><b>練習期間</b>朝のLINEのカードで承認しても、自動では投稿しません</div>`;
  const latest = t.posted.map((d) => t.metrics.filter((m) => m.draft_id === d.id).sort((a, b) => b.age_days - a.age_days)[0]).filter(Boolean);
  const sum = (k) => latest.reduce((a, m) => a + (m[k] || 0), 0);
  const perf = t.posted.length
    ? `<div class="row"><span>投稿数（直近14日）</span><span>${t.posted.length}本</span></div>
       <div class="row"><span>表示回数（合計）</span><span>${sum("views").toLocaleString("ja-JP")}</span></div>
       <div class="row"><span>いいね・返信・再投稿</span><span>${sum("likes")}・${sum("replies")}・${sum("reposts")}</span></div>`
    : `<div class="empty">まだ投稿はありません</div>`;
  const stale = (f) => (data.now.getTime() - new Date(`${f.checked_at}T00:00:00+09:00`).getTime()) / 86400e3 > 7;
  const facts = list(t.facts, (f) => `<div class="item"><b>${esc(f.carrier)}</b> ${esc(f.plan)}：${esc(f.item)} <b>${esc(f.value_text)}</b>
    <div class="meta${stale(f) ? " urgent" : ""}">確認日 ${esc(f.checked_at)}${stale(f) ? "（7日を過ぎたので投稿には使わない）" : ""}${f.note ? `・${esc(f.note)}` : ""}・<a class="link" href="${esc(f.source_url)}" target="_blank" rel="noopener">公式ページ</a></div></div>`,
    "まだありません（公式ページで確認できた料金を、確認日つきで入れていきます）");
  const a8 = list(t.a8, (w) => `<div class="row"><span>${esc(w.week_start)}の週</span><span>${w.confirmed ?? "-"}件・${w.reward_yen != null ? yen(w.reward_yen) : "-"}</span></div>`, "まだ記録はありません");
  return (
    card("スマホ代ラボ（Threads @sumahodai_labo）", status +
      `<div class="small"><a class="link" href="https://sumahodai-lab.com" target="_blank" rel="noopener">サイトを開く</a>　<a class="link" href="https://www.threads.net/@sumahodai_labo" target="_blank" rel="noopener">Threadsを開く</a></div>`) +
    card("今日の投稿", list(latestDrafts(today), (d) => draftItem(d, true), "まだありません（毎朝5:00に作ります）")) +
    card("成績", perf) +
    card("費用（今月）", bizBar("threads")) +
    card("最近の投稿・下書き（14日）", list(t.drafts.filter((d) => d.for_date !== today).slice(0, 30), (d) => draftItem(d, false), "まだありません")) +
    card("料金の一覧表", facts, t.facts.length) +
    card("A8の成果（週ごと・ボスが送った合計）", a8)
  );
}

// ---------- 事業部：本の宣伝動画（YouTubeショート） ----------
// 1本ごとの制作費・公開日・再生回数（制作担当が書く）。AIは使わない。
// 動画の制作費は、お休み中のガジェット無茶検証（TikTok）の分も合わせて数える（2026-12-29 ボス決定）
const PROMO_MONTH_TARGET = 3000; // 目安（週2本×1本約350円）
const PROMO_MONTH_CAP = 4000;    // 上限（ボスが決めた）
function promoMonthCost(month = jstDate(data.now).slice(0, 7)) {
  return data.promo.videos.filter((v) => (v.made_on || "").slice(0, 7) === month).reduce((a, v) => a + (v.cost_yen || 0), 0);
}
function videoMonthCost(month = jstDate(data.now).slice(0, 7)) {
  const mucha = data.mucha.ok ? data.mucha.videos.filter((v) => (v.made_on || "").slice(0, 7) === month).reduce((a, v) => a + (v.cost_yen || 0), 0) : 0;
  return promoMonthCost(month) + mucha;
}
function videoTotalCost() {
  return data.promo.videos.reduce((a, v) => a + (v.cost_yen || 0), 0) + (data.mucha.ok ? data.mucha.videos.reduce((a, v) => a + (v.cost_yen || 0), 0) : 0);
}
function promoLine() {
  if (!data.promo.ok) return "準備中";
  const posted = data.promo.videos.filter((v) => v.kind === "posted");
  return `公開 ${posted.length}本・今月の制作費 ${yen(videoMonthCost())}`;
}
function videoCostBody(now) {
  const month = jstDate(now).slice(0, 7);
  const spent = videoMonthCost(month);
  const cls = spent / PROMO_MONTH_CAP >= 0.9 ? "bad" : spent / PROMO_MONTH_CAP >= 0.7 ? "warn" : "";
  const promoRows = data.promo.videos.filter((v) => (v.made_on || "").slice(0, 7) === month)
    .map((v) => `<div class="row"><span>宣伝${pad2(v.no)} ${esc(v.title.slice(0, 22))}</span><span>${yen(v.cost_yen || 0)}</span></div>`);
  const muchaMonth = data.mucha.ok ? data.mucha.videos.filter((v) => (v.made_on || "").slice(0, 7) === month).reduce((a, v) => a + (v.cost_yen || 0), 0) : 0;
  const muchaRow = muchaMonth ? [`<div class="row"><span>TikTok（無茶検証・お休み中）</span><span>${yen(muchaMonth)}</span></div>`] : [];
  const rowsHtml = [...promoRows, ...muchaRow];
  return `<div class="row"><span>今月</span><span>${yen(spent)} / 上限 ${yen(PROMO_MONTH_CAP)}</span></div>
    <div class="bar ${cls}"><div style="width:${Math.min(100, (spent / PROMO_MONTH_CAP) * 100)}%"></div></div>
    <div class="small muted">目安は月${yen(PROMO_MONTH_TARGET)}（週2本×1本約350円）</div>` +
    (rowsHtml.length ? rowsHtml.join("") : `<div class="empty">今月はまだありません</div>`) +
    `<div class="row"><span>これまでの合計</span><span>${yen(videoTotalCost())}</span></div>
    <div class="small muted">xAI（動画・絵）とOpenAI（読み上げ）。ボスが直接チャージする分で、AI会社の上限とは別枠です。TikTokで使った分も合わせています</div>`;
}
function promoCard(v) {
  const when = v.posted_at ? jstDate(new Date(v.posted_at)).slice(5).replace("-", "/") : "";
  const future = v.posted_at && new Date(v.posted_at) > data.now;
  const pill = v.kind === "posted" ? `<span class="pill">${future ? "予約済み" : "公開"} ${when}</span>` : `<span class="pill">試作</span>`;
  const views = v.views != null ? `再生 ${v.views.toLocaleString("ja-JP")}回（${esc((v.views_at || "").slice(5).replace("-", "/"))}時点）・` : "";
  const link = v.url ? ` <a class="link" href="${esc(v.url)}" target="_blank" rel="noopener">見る →</a>` : "";
  return `<div class="item">${pill} 宣伝${pad2(v.no)} ${esc(v.title)}${link}
    <div class="meta">${views}制作費 ${yen(v.cost_yen || 0)}${v.notes ? `・${esc(v.notes)}` : ""}</div></div>`;
}
function viewPromo() {
  if (!data.promo.ok) {
    return card("本の宣伝動画（YouTubeショート）", `<div class="empty">準備中です（データベースの設定がまだのようです）</div>`);
  }
  const posted = data.promo.videos.filter((v) => v.kind === "posted");
  const trials = data.promo.videos.filter((v) => v.kind !== "posted");
  const muchaN = data.mucha.ok ? data.mucha.videos.length : 0;
  return (
    card("本の宣伝動画（YouTubeショート）", `<div class="small muted">1冊目（Japan Trip Planner）を宣伝する英語のショート。週2本（水 英19時・土 英10時）。企画と制作は制作担当（Claude Code）、絵と確認はボス</div>`) +
    card("動画の制作費", videoCostBody(data.now)) +
    card("公開した動画", list(posted, promoCard, "まだありません"), posted.length) +
    card("試作", list(trials, promoCard, "まだありません"), trials.length) +
    (muchaN ? card("ガジェット無茶検証（TikTok・お休み中）", `<div class="row"><span>作った動画</span><span>${muchaN}本</span></div><div class="small muted">12/14からお休み中。データは消さずに残しています。制作費は上の「動画の制作費」に合わせて数えています</div>`) : "")
  );
}

// ---------- 改善の記録表（ai-company/supabase/migrations/0034） ----------
// 変える前に「見る数字・合格の基準・くらべる相手・答え合わせの日」を決め、答え合わせで結果とわかったことを書く。
// 数字が足りなければ「まだわからない」（失敗にしない・戻さない）。結果の出ているものは「守るもの」。AIは使わない。
const KAIZEN_STATUS = { waiting: "答え合わせ待ち", better: "良くなった", same: "変わらない", worse: "悪くなった", unknown: "まだわからない", reverted: "元に戻した", protected: "守るもの" };
const kaizenOpen = () => data.kaizen.rows.filter((r) => r.status === "waiting" || r.status === "unknown").sort((a, b) => (a.check_on || "9").localeCompare(b.check_on || "9"));
function kaizenHomeCard() {
  if (!data.kaizen.ok) return "";
  const open = kaizenOpen();
  const next = open[0];
  const lessons = data.kaizen.rows.filter((r) => r.lesson).length;
  return card("改善の記録",
    `<div class="row"><span>答え合わせ待ち</span><span>${open.length}件</span></div>` +
    (next ? `<div class="small muted">次は ${next.check_on ? md2(next.check_on) : ""}：${esc(next.area)}「${esc(next.title.slice(0, 30))}」</div>` : "") +
    `<div class="row"><span>わかったこと</span><span>${lessons}件</span></div>` +
    `<div class="small"><a class="link" href="#history/kaizen">くわしく見る →</a></div>`);
}
function kaizenDetail(r) {
  const line = (label, v) => (v ? `<p><b>${label}</b><br>${esc(v)}</p>` : "");
  return line("気づいたこと", r.observed) + line(r.kind === "protect" ? "守る中身" : "変えたこと", r.change) + line("ねらい", r.aim) +
    line("見る数字", r.metric) + line("合格の基準（変える前に決めたもの）", r.pass_rule) + line("くらべる相手", r.compare_with) +
    line("変える前の状態・戻し方", r.before_state) + line("結果", r.result) +
    line(r.lesson ? `わかったこと（${r.confidence === "confirmed" ? "確か" : "仮説"}）` : "", r.lesson);
}
function kaizenItem(r) {
  const due = r.check_on && (r.status === "waiting" || r.status === "unknown") ? `答え合わせ ${md2(r.check_on)}・` : "";
  return `<details class="item"><summary><span class="pill">${KAIZEN_STATUS[r.status] ?? esc(r.status)}</span>${esc(r.title)}
    <div class="meta">${due}${esc(r.area)}・${md2(r.logged_on)}に記録</div></summary><div class="md small">${kaizenDetail(r)}</div></details>`;
}
function viewKaizen() {
  if (!data.kaizen.ok) return card("改善の記録", `<div class="empty">準備中です（データベースの設定がまだのようです）</div>`);
  const open = kaizenOpen();
  const lessons = data.kaizen.rows.filter((r) => r.lesson).sort((a, b) => (a.confidence === "confirmed" ? -1 : 0) - (b.confidence === "confirmed" ? -1 : 0));
  const protect = data.kaizen.rows.filter((r) => r.kind === "protect");
  const done = data.kaizen.rows.filter((r) => r.kind !== "protect" && r.status !== "waiting" && r.status !== "unknown");
  return (
    card("改善の記録", `<div class="small muted">毎日何かを変えるのではなく、本当に直すべき所だけを直します。変える前に「見る数字・合格の基準・くらべる相手・答え合わせの日」を決めます。数字が足りないときは「まだわからない」として、戻さずに待ちます。結果が出ているものは「守るもの」として軽く触りません</div>`) +
    card("答え合わせ待ち", list(open, kaizenItem, "今はありません"), open.length) +
    card("わかったこと", list(lessons, (r) => `<div class="item"><span class="pill">${r.confidence === "confirmed" ? "確か" : "仮説"}</span>${esc(r.lesson)}<div class="meta">${esc(r.area)}「${esc(r.title.slice(0, 30))}」から</div></div>`, "まだありません（答え合わせが終わるとたまっていきます）"), lessons.length) +
    card("守るもの", list(protect, kaizenItem, "まだありません"), protect.length) +
    card("答え合わせが終わったもの", list(done, kaizenItem, "まだありません"), done.length)
  );
}

// ---------- 事業部：ガジェット無茶検証（TikTok） ----------
// 動画カルテ（制作担当が書く）と、48時間後・7日後の数字（ボスがここから入れる）。AIは使わない。
const MUCHA_MONTH_BUDGET = 5000; // 動画の制作費の月の目安（ボスが決めた：月5,000円で12本）
const CHECKPOINT = { "48h": "48時間後", "7d": "7日後" };
const pad2 = (n) => String(n).padStart(2, "0");
const muchaMetric = (v, cp) => data.mucha.metrics.find((m) => m.video_id === v.id && m.checkpoint === cp);
/** 投稿から48時間・7日たったのに数字がない動画（ai-company/src/mucha.ts と同じ考え方） */
function muchaDue() {
  const out = [];
  for (const v of [...data.mucha.videos].sort((a, b) => a.no - b.no)) {
    if (!v.posted_at) continue;
    const age = (data.now.getTime() - new Date(v.posted_at).getTime()) / 86400e3;
    if (age > 30) continue;
    if (age >= 7 && !muchaMetric(v, "7d")) out.push({ v, cp: "7d" });
    else if (age >= 2 && age < 7 && !muchaMetric(v, "48h")) out.push({ v, cp: "48h" });
  }
  return out;
}
function muchaMonthCost() {
  const month = jstDate(data.now).slice(0, 7);
  return data.mucha.videos.filter((v) => (v.made_on || "").slice(0, 7) === month).reduce((a, v) => a + (v.cost_yen || 0), 0);
}
function muchaLine() {
  if (!data.mucha.ok) return "準備中";
  const due = muchaDue();
  return `動画 ${data.mucha.videos.length}本${due.length ? `・数字の入力待ち ${due.length}件` : ""}・今月の制作費 ${yen(muchaMonthCost())}`;
}
const toLocalInput = (iso) => (iso ? new Date(new Date(iso).getTime() + JST).toISOString().slice(0, 16) : "");
const num = (v, unit = "") => (v === null || v === undefined || v === "" ? "-" : `${Number(v).toLocaleString("ja-JP")}${unit}`);

function metricsForm(v, cp) {
  const m = muchaMetric(v, cp) || {};
  const f = (name, label, step = "1", min = "0", max = "") =>
    `<label>${label}<input name="${name}" type="number" inputmode="decimal" step="${step}" min="${min}"${max ? ` max="${max}"` : ""} value="${m[name] ?? ""}"${name === "views" ? " required" : ""}></label>`;
  return `<form class="form" data-form="mucha-metrics" data-video="${esc(v.id)}" data-cp="${cp}">
    <div class="subhead">${CHECKPOINT[cp]}の数字${m.entered_at ? `<span class="muted small">（${fmt(m.entered_at)} 入力済み・直せます）</span>` : ""}</div>
    <div class="grid">
      ${f("views", "再生回数")}${f("avg_watch_sec", "平均視聴時間（秒）", "0.1", "0", "600")}${f("completion_pct", "最後まで見た割合（%）", "0.1", "0", "100")}
      ${f("likes", "いいね")}${f("comments", "コメント")}${f("saves", "保存")}${f("shares", "シェア")}${f("new_followers", "フォロワーの増減", "1", "-1000000")}
    </div>
    <button type="submit">${CHECKPOINT[cp]}の数字を保存</button>
    <div class="form-msg small"></div></form>`;
}
function bossForm(v) {
  return `<form class="form" data-form="mucha-boss" data-video="${esc(v.id)}">
    <div class="subhead">ボスの評価・投稿日時</div>
    <div class="grid">
      <label>点数（0〜100）<input name="boss_score" type="number" min="0" max="100" step="1" value="${v.boss_score ?? ""}"></label>
      <label>投稿した日時<input name="posted_at" type="datetime-local" value="${toLocalInput(v.posted_at)}"></label>
    </div>
    <label class="wide">ひとこと<textarea name="boss_note" maxlength="500" rows="2">${esc(v.boss_note || "")}</textarea></label>
    <button type="submit">評価・日時を保存</button>
    <div class="form-msg small"></div></form>`;
}
function videoCard(v) {
  const m48 = muchaMetric(v, "48h");
  const m7 = muchaMetric(v, "7d");
  const latest = m7 || m48;
  const head = `<span class="pill">${v.posted_at ? "投稿済み" : "未投稿"}</span>${pad2(v.no)} ${esc(v.title)}` +
    (latest ? `<span class="muted small">　再生 ${num(latest.views)}・最後まで ${num(latest.completion_pct, "%")}（${CHECKPOINT[latest.checkpoint]}）</span>` : "");
  const spec = [
    ["商品", v.product], ["つかみ", v.hook], ["今回試したこと", v.test_point], ["場面数", v.scenes ? `${v.scenes}場面` : ""],
    ["長さ", v.length_sec ? `${v.length_sec}秒` : ""], ["BGM", v.bgm], ["作り直し", `${v.remakes ?? 0}回`], ["制作費", yen(v.cost_yen || 0)],
    ["完成", v.made_on], ["投稿", v.posted_at ? fmt(v.posted_at) : "まだ"], ["ボスの点数", v.boss_score != null ? `${v.boss_score}点` : "-"],
  ].filter(([, val]) => val).map(([k, val]) => `<div class="row"><span>${k}</span><span>${esc(val)}</span></div>`).join("");
  const table = `<table class="mtable"><tr><th></th><th>48時間後</th><th>7日後</th></tr>` +
    [["views", "再生"], ["avg_watch_sec", "平均視聴（秒）"], ["completion_pct", "最後まで（%）"], ["likes", "いいね"], ["comments", "コメント"],
      ["saves", "保存"], ["shares", "シェア"], ["new_followers", "フォロワー増減"]]
      .map(([k, l]) => `<tr><td>${l}</td><td>${num(m48?.[k])}</td><td>${num(m7?.[k])}</td></tr>`).join("") + `</table>`;
  return `<details class="item" id="mucha-${pad2(v.no)}"><summary>${head}</summary>
    <div class="spec">${spec}</div>
    ${v.boss_note ? `<div class="meta">ボスのひとこと：${esc(v.boss_note)}</div>` : ""}
    ${v.notes ? `<details class="item"><summary class="small">制作メモ</summary><pre class="report">${esc(v.notes)}</pre></details>` : ""}
    ${table}
    ${bossForm(v)}${metricsForm(v, "48h")}${metricsForm(v, "7d")}</details>`;
}
function muchaChart() {
  const vids = [...data.mucha.videos].sort((a, b) => a.no - b.no).slice(-12);
  const pts = vids.map((v) => ({ v, m: muchaMetric(v, "48h") })).filter((x) => x.m);
  if (!pts.length) return `<div class="empty">まだ数字はありません（投稿から48時間たったら入力してください）</div>`;
  const maxViews = Math.max(1, ...pts.map((x) => x.m.views));
  const bars = (key, max, label, unit) => `<div class="small muted">${label}</div>` + pts.map(({ v, m }) => {
    const val = Number(m[key] ?? 0);
    return `<div class="row"><span>${pad2(v.no)} ${esc((v.product || v.title).slice(0, 14))}</span><span>${num(m[key], unit)}</span></div>
      <div class="bar"><div style="width:${Math.min(100, (val / max) * 100)}%"></div></div>`;
  }).join("");
  return bars("views", maxViews, "再生回数（48時間後）", "") + bars("completion_pct", 100, "最後まで見た割合（48時間後）", "%");
}
function viewMucha() {
  if (!data.mucha.ok) {
    return card("ガジェット無茶検証（TikTok）", `<div class="empty">準備中です（データベースの設定がまだのようです）</div>`);
  }
  const due = muchaDue();
  const dueBody = due.length
    ? due.map(({ v, cp }) => `<div class="item"><span class="pill">入力待ち</span><a class="link" href="#biz/mucha" data-open="mucha-${pad2(v.no)}">${pad2(v.no)} ${esc(v.title)}</a>の${CHECKPOINT[cp]}の数字
        <div class="meta">TikTokの動画の「アナリティクス」の数字を、下の動画カルテの入力欄に入れてください</div></div>`).join("")
    : `<div class="empty">今、入力が必要な数字はありません</div>`;
  const spent = muchaMonthCost();
  const pct = Math.min(100, (spent / MUCHA_MONTH_BUDGET) * 100);
  const cls = spent / MUCHA_MONTH_BUDGET >= 0.9 ? "bad" : spent / MUCHA_MONTH_BUDGET >= 0.7 ? "warn" : "";
  const madeThisMonth = data.mucha.videos.filter((v) => (v.made_on || "").slice(0, 7) === jstDate(data.now).slice(0, 7)).length;
  const cost = `<div class="row"><span>今月の制作費</span><span>${yen(spent)} / 目安 ${yen(MUCHA_MONTH_BUDGET)}</span></div>
    <div class="bar ${cls}"><div style="width:${pct}%"></div></div>
    <div class="row"><span>今月作った本数</span><span>${madeThisMonth}本${madeThisMonth ? `（1本平均 ${yen(spent / madeThisMonth)}）` : ""}</span></div>
    <div class="small muted">xAI（動画）とOpenAI（読み上げ）にボスが直接チャージする分。AI会社の上限とは別枠です</div>`;
  return (
    card("ガジェット無茶検証（TikTok）", `<div class="small muted">ガジェットの推しポイントを、無茶なスケールで検証する動画。作り方は制作担当（Claude Code）、点数と数字はボス</div>`) +
    card("ボスにお願い", dueBody, due.length || undefined) +
    card("成績", muchaChart()) +
    card("費用（今月）", cost) +
    card("動画カルテ", list(data.mucha.videos, videoCard, "まだありません"), data.mucha.videos.length)
  );
}

// 入力欄の保存（ガジェット無茶検証だけ）
document.addEventListener("submit", async (e) => {
  const form = e.target.closest("form[data-form]");
  if (!form || !form.dataset.form.startsWith("mucha")) return;
  e.preventDefault();
  const msg = form.querySelector(".form-msg");
  const btn = form.querySelector("button");
  const val = (name) => { const x = form.elements[name]?.value?.trim(); return x === "" || x === undefined ? null : x; };
  const n = (name) => (val(name) === null ? null : Number(val(name)));
  btn.disabled = true;
  msg.textContent = "保存中…";
  try {
    let res;
    if (form.dataset.form === "mucha-metrics") {
      if (n("views") === null) throw new Error("再生回数を入れてください");
      res = await db.from("mucha_metrics").upsert({
        video_id: form.dataset.video, checkpoint: form.dataset.cp, views: n("views"), avg_watch_sec: n("avg_watch_sec"),
        completion_pct: n("completion_pct"), likes: n("likes"), comments: n("comments"), saves: n("saves"), shares: n("shares"),
        new_followers: n("new_followers"), entered_at: new Date().toISOString(),
      }, { onConflict: "video_id,checkpoint" });
    } else {
      const posted = val("posted_at");
      res = await db.from("mucha_videos").update({
        boss_score: n("boss_score"), boss_note: val("boss_note") ?? "",
        posted_at: posted ? new Date(`${posted}:00+09:00`).toISOString() : null,
      }).eq("id", form.dataset.video);
    }
    if (res.error) throw new Error(res.error.message);
    msg.textContent = "保存しました";
    const openId = form.closest("details[id]")?.id;
    await refresh();
    if (openId) { const d = document.getElementById(openId); if (d) { d.open = true; d.scrollIntoView({ block: "start" }); } }
  } catch (err) {
    msg.textContent = `保存できませんでした：${err.message}`;
    msg.classList.add("error");
    btn.disabled = false;
  }
});
// 「入力待ち」から、その動画のカルテを開く
document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-open]");
  if (!a) return;
  e.preventDefault();
  const d = document.getElementById(a.dataset.open);
  if (d) { d.open = true; d.scrollIntoView({ behavior: "smooth", block: "start" }); }
});

function viewArtifacts() {
  return card(
    "成果物",
    list(data.artifacts, (a) => {
      const t = data.taskById[a.task_id];
      return `<div class="item"><a class="link" href="#artifact/${a.id}">${esc(a.title)}</a>
        <div class="meta">${fmt(a.created_at)}${t ? `・${esc(dept(t.department_key))}` : ""}</div></div>`;
    }, "まだありません"),
    data.artifacts.length,
  );
}

async function viewArtifact(id) {
  const [a] = await rows(db.from("artifacts").select("id,task_id,title,content,created_at").eq("id", id).limit(1), "artifacts");
  if (!a) return card("成果物", `<div class="empty">見つかりません</div>`);
  const [r] = await rows(db.from("dept_reports").select("did,findings,issues,proposals").eq("task_id", a.task_id).limit(1), "dept_reports");
  const summary = r
    ? card("要点", `<div class="md">${md(`**やったこと**\n\n${r.did}\n\n**分かったこと**\n\n${r.findings}` +
        (r.issues ? `\n\n**問題**\n\n${r.issues}` : "") + (r.proposals ? `\n\n**提案**\n\n${r.proposals}` : ""))}</div>`)
    : "";
  return `<p><a class="link" href="#biz/kdp">← KDPに戻る</a></p>` +
    card(a.title, `<div class="meta small">${fmt(a.created_at)}</div>`) + summary +
    card("本文", `<div class="md">${md(a.content)}</div>`);
}

function viewHistory(sub = "reports") {
  const seg = [["kaizen", "改善の記録"], ["reports", "朝の報告"], ["decisions", "CEOの判断"], ["instructions", "ボスの指示"], ["tasks", "仕事"], ["notices", "通知"], ["production", "制作担当"], ["policy", "方針・事業"]];
  const nav = `<div class="segment">${seg.map(([k, l]) => `<a href="#history/${k}" class="${k === sub ? "active" : ""}">${l}</a>`).join("")}</div>`;
  let body = "";
  if (sub === "kaizen") {
    body = viewKaizen();
  } else if (sub === "reports") {
    body = card("朝の報告", list(data.reports, (r) => `<details class="item"><summary>${esc(r.report_date)}${r.delivery_error ? "（送信失敗）" : ""}</summary><pre class="report">${esc(r.rendered)}</pre></details>`, "まだありません"));
  } else if (sub === "decisions") {
    body = card("CEOが決めたこと", list(data.decisions, (d) => `<div class="item">${esc(d.summary)}<div class="meta">${fmt(d.created_at)}・理由：${esc(d.rationale)}</div></div>`));
  } else if (sub === "instructions") {
    body = card("ボスの指示とCEOの理解", list(data.instructions, (i) => `<details class="item"><summary><span class="pill">${INSTR_STATUS[i.status] ?? i.status}</span>${fmt(i.created_at)} ${esc(i.body.slice(0, 40))}…</summary>
      <pre class="report">${esc(i.body)}</pre>${i.ceo_interpretation ? `<div class="md"><p><b>CEOの理解</b></p>${md(i.ceo_interpretation)}</div>` : ""}</details>`));
  } else if (sub === "tasks") {
    body = card("最近の仕事", list(data.recentTasks, (t) => `<div class="item"><span class="pill">${TASK_STATUS[t.status] ?? t.status}</span>${esc(t.title)}
      <div class="meta">${fmt(t.created_at)}・${esc(dept(t.department_key))}${t.last_error ? `・${esc(t.last_error.slice(0, 140))}` : ""}</div></div>`));
  } else if (sub === "notices") {
    body = card("LINEへの通知", list(data.notifications, (n) => `<details class="item"><summary><span class="pill">${n.kind === "alert" ? "お知らせ" : "CEOの返信"}</span>${fmt(n.created_at)}${n.delivered ? "" : "（未配信）"}</summary><pre class="report">${esc(n.body)}</pre></details>`));
  } else if (sub === "production") {
    body = card("制作担当からの報告（CEOに共有済み）", list(data.productionUpdates, (u) => `<div class="item">${esc(u.body)}<div class="meta">${fmt(u.created_at)}</div></div>`, "まだありません"));
  } else if (sub === "policy") {
    body =
      card("事業", list(data.businesses, (b) => `<details class="item"><summary>${esc(b.name)}（${b.status === "active" ? "進行中" : esc(b.status)}）</summary><pre class="report">${esc(b.description)}\n\n目標：${esc(b.kpi)}</pre></details>`)) +
      card("有効な方針", list(data.policies, (p) => `<details class="item"><summary>${esc(p.title)} v${p.version}</summary><pre class="report">${esc(p.body)}</pre></details>`));
  }
  return nav + body;
}

function viewCost() {
  const now = data.now;
  const b = budget();
  const days = [];
  for (let i = 13; i >= 0; i--) {
    const start = jstDayStart(new Date(now.getTime() - i * 86400e3));
    const end = new Date(start.getTime() + 86400e3);
    const v = data.usage.filter((u) => { const t = new Date(u.created_at); return t >= start && t < end; }).reduce((a, u) => a + Number(u.cost_yen), 0);
    days.push({ label: jstDate(start).slice(8), v });
  }
  const max = Math.max(b.dailyCap, ...days.map((d) => d.v));
  const chart = `<div class="chart">${days.map((d) => `<div style="height:${(d.v / max) * 100}%" title="${yen(d.v)}"></div>`).join("")}</div>
    <div class="chart-labels">${days.map((d) => `<span>${Number(d.label)}</span>`).join("")}</div>
    <div class="small muted">棒の高さの上端＝1日の上限 ${yen(b.dailyCap)}</div>`;

  const monthStart = jstMonthStart(now);
  const monthRows = data.usage.filter((u) => new Date(u.created_at) >= monthStart);
  const byPurpose = {};
  for (const u of monthRows) byPurpose[u.purpose] = (byPurpose[u.purpose] || 0) + Number(u.cost_yen);
  const month = monthRows.reduce((a, u) => a + Number(u.cost_yen), 0);
  const waste = monthRows.filter((u) => u.ok === false).reduce((a, u) => a + Number(u.cost_yen), 0);
  const searches = monthRows.reduce((a, u) => a + (u.web_searches || 0), 0);
  const c = credit();

  return (
    card("事業部ごとの今月の費用", bizBar("kdp") + bizBar("threads") + bizBar("company") +
      `<div class="small muted">事業部ごとに上限があり、超えるとその事業部のAIだけが止まります</div>`) +
    (data.promo.ok || data.mucha.ok ? card("動画の制作費（本の宣伝動画）", videoCostBody(now)) : "") +
    card("直近14日の費用（AI）", chart) +
    card("今月", `<div class="row"><span>使った額</span><span>${yen(month)} / ${yen(b.monthLimit)}</span></div>
      <div class="row"><span>失敗でムダになった額</span><span>${yen(waste)}</span></div>
      <div class="row"><span>Web検索の回数</span><span>${searches}回</span></div>` +
      Object.entries(byPurpose).sort((x, y) => y[1] - x[1]).map(([k, v]) => `<div class="row"><span>${esc(PURPOSE[k] ?? k)}</span><span>${yen(v)}</span></div>`).join("")) +
    (c ? card("Claude APIの残高（計算上）", `<div class="row"><span>残高</span><span>約$${c.remainingUsd.toFixed(2)}</span></div>
      <div class="row"><span>最近の使用ペース</span><span>1日 約$${c.burnUsd.toFixed(2)}</span></div>
      <div class="row"><span>あと</span><span>約${Math.floor(c.daysLeft)}日分</span></div>
      <div class="small muted">Consoleの表示とずれたら、LINEで「残高 25.5」のように送ると合わせられます</div>`) : "") +
    card("月の上限", `<div class="row"><span>運用費の上限（会社全体）</span><span>${yen(b.cap)}</span></div>
      <div class="small muted">ボスが決めた最大は${yen(ABSOLUTE_CAP)}。上げるときは事前に確認します</div>
      <div class="row"><span>AIに使える上限</span><span>${yen(b.monthLimit)}</span></div>
      <div class="row"><span>1日の上限</span><span>${yen(b.dailyCap)}</span></div>`)
  );
}

// ---------- 画面の切り替え ----------
async function render() {
  const [tab, arg] = (location.hash.replace("#", "") || "home").split("/");
  const TAB_OF = { artifact: "biz", artifacts: "biz", kdp: "biz", sumaho: "biz", mucha: "biz", promo: "biz", input: "home" };
  document.querySelectorAll(".tabs a").forEach((a) => a.classList.toggle("active", a.dataset.tab === (TAB_OF[tab] ?? tab)));
  const view = $("#view");
  try {
    if (!data) await load();
    if (tab === "office") view.innerHTML = viewOffice();
    else if (tab === "biz") view.innerHTML = viewBiz(arg);
    else if (tab === "kdp" || tab === "sumaho") view.innerHTML = viewBiz(tab); // 前の住所（#kdp・#sumaho）も開けるように
    else if (tab === "artifacts") view.innerHTML = viewArtifacts();
    else if (tab === "artifact") view.innerHTML = await viewArtifact(arg);
    else if (tab === "history") view.innerHTML = viewHistory(arg);
    else if (tab === "cost") view.innerHTML = viewCost() + ledgerCard() + savingsCard(); // 副業の収支と貯金はいちばん下（ボスの希望）
    else if (tab === "input") { view.innerHTML = viewInput(); showShareSum(); }
    else view.innerHTML = viewHome();
  } catch (e) {
    view.innerHTML = card("読み込めませんでした", `<div class="error">${esc(e.message)}</div><div class="small muted">ログインし直すか、少し待ってから「更新」を押してください</div>`);
  }
  window.scrollTo(0, 0);
}

async function refresh() {
  data = null;
  $("#updated").textContent = "読み込み中…";
  await render();
}

async function showApp() {
  $("#login").hidden = true;
  $("#app").hidden = false;
  await refresh();
}

function showLogin() {
  $("#app").hidden = true;
  $("#login").hidden = false;
}

$("#loginForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("#loginError");
  err.hidden = true;
  const { error } = await db.auth.signInWithPassword({ email: $("#email").value.trim(), password: $("#password").value });
  if (error) {
    err.textContent = "ログインできませんでした。メールアドレスとパスワードを確認してください。";
    err.hidden = false;
    return;
  }
  $("#password").value = "";
  await showApp();
});
$("#logout").addEventListener("click", async () => {
  await db.auth.signOut();
  data = null;
  showLogin();
});
$("#refresh").addEventListener("click", refresh);
window.addEventListener("hashchange", render);
document.addEventListener("visibilitychange", () => {
  // しばらく閉じていた画面を開き直したら、最新の記録を読み直す
  if (document.visibilityState === "visible" && data && Date.now() - data.now.getTime() > 5 * 60e3) refresh();
});

(async () => {
  const { data: s } = await db.auth.getSession();
  if (s.session) await showApp();
  else showLogin();
})();
