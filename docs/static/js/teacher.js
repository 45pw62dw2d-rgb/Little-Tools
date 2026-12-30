(() => {
  "use strict";

  const CODE = (() => {
    const params = new URLSearchParams(location.search);
    if (params.get("code")) return params.get("code").toUpperCase();
    const parts = location.pathname.split("/").filter(Boolean);
    return (parts[parts.length - 1] || "").toUpperCase();
  })();
  const LOCAL_MODE = Boolean(window.CLASSFLOW_LOCAL_MODE);
  const CSRF_TOKEN = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const API_BASE = `/api/classrooms/${encodeURIComponent(CODE)}`;
  const $ = (id) => document.getElementById(id);
  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const state = {
    data: null,
    view: "overview",
    analyticsFilter: "all",
    analyticsSearch: "",
    rosterSearch: "",
    callDisplay: null,
    spinning: false,
    polling: null,
    quizOptionsInitialized: false,
  };

  const VIEW_META = {
    overview: { kicker: "课堂工作台", title: "课堂总览" },
    attendance: { kicker: "ATTENDANCE", title: "签到" },
    call: { kicker: "FAIR RANDOM CALL", title: "随机点名" },
    groups: { kicker: "SMART GROUPS", title: "智能分组" },
    quiz: { kicker: "LIVE QUIZ", title: "随堂测" },
    analytics: { kicker: "CLASS INSIGHTS", title: "学情分析" },
  };

  const ICONS = {
    attendance: '<circle cx="8" cy="8" r="3"/><path d="M2.5 20c.4-3.6 2.4-6 5.5-6s5.1 2.4 5.5 6"/><path d="m15.5 12 2 2 4-5"/>',
    quiz: '<path d="M5 4h14a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-7l-4.5 3v-3H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2Z"/><path d="M9.5 9.3a2.5 2.5 0 1 1 3.4 2.3c-.6.3-.9.7-.9 1.4"/><circle cx="12" cy="15.3" r=".5" fill="currentColor"/>',
    accuracy: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
    engagement: '<path d="M4 20V10M10 20V4M16 20v-7M22 20H2"/><path d="m4 8 6-4 6 8 5-6"/>',
    users: '<path d="M16 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="8.5" cy="7" r="4"/><path d="M20 8v6M23 11h-6"/>',
    trend: '<path d="m3 17 6-6 4 4 8-9"/><path d="M15 6h6v6"/>',
    attention: '<path d="M12 3 2.5 20h19L12 3Z"/><path d="M12 9v5M12 17.5v.1"/>',
    check: '<path d="m5 12 4.5 4.5L19 7"/>',
    clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
  };

  function icon(name, className = "svg-icon") {
    return `<svg class="${className}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.check}</svg>`;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function csvSafeCell(value) {
    if (typeof value === "string" && /^[\s]*[=+\-@\t\r]/.test(value)) return `'${value}`;
    return value;
  }

  function clampPercent(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) return 0;
    return Math.max(0, Math.min(100, number));
  }

  function displayPercent(value) {
    const number = Number(value) || 0;
    return `${Number.isInteger(number) ? number : number.toFixed(1)}%`;
  }

  function formatTime(iso, withTime = true) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    const day = `${date.getMonth() + 1}月${date.getDate()}日`;
    if (!withTime) return day;
    const hours = String(date.getHours()).padStart(2, "0");
    const minutes = String(date.getMinutes()).padStart(2, "0");
    return `${day} ${hours}:${minutes}`;
  }

  function formatDate(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return new Intl.DateTimeFormat("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(date);
  }

  function formatChipDate(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    return `${date.getMonth() + 1}/${date.getDate()}`;
  }

  function formatDay(iso) {
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return { day: "—", month: "—" };
    return { day: String(date.getDate()).padStart(2, "0"), month: `${date.getMonth() + 1}月` };
  }

  function avatarMarkup(name, id, extraClass = "") {
    const safeName = escapeHtml(name || "?");
    const initial = escapeHtml((name || "?").slice(0, 1));
    const tone = (Number(id) % 5) + 1;
    return `<span class="tiny-avatar tone-${tone} ${extraClass}" aria-hidden="true">${initial}</span>`;
  }

  function statusLabel(status) {
    return { excellent: "积极", steady: "平稳", attention: "需关注" }[status] || status;
  }

  function showToast(message, type = "success") {
    const region = $("toastRegion");
    if (!region) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    region.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 230);
    }, 2700);
  }

  function setBusy(button, busy, busyText = "处理中…") {
    if (!button) return;
    if (busy) {
      if (!button.dataset.originalHtml) button.dataset.originalHtml = button.innerHTML;
      button.disabled = true;
      button.innerHTML = `<span class="spinner"></span> ${busyText}`;
    } else {
      button.disabled = false;
      if (button.dataset.originalHtml) button.innerHTML = button.dataset.originalHtml;
    }
  }

  async function api(path, options = {}) {
    const method = (options.method || "GET").toUpperCase();
    const init = { method, headers: {}, credentials: "same-origin" };
    if (options.body !== undefined) {
      init.headers["Content-Type"] = "application/json";
      init.body = JSON.stringify(options.body);
    }
    if (!["GET", "HEAD", "OPTIONS"].includes(method)) {
      init.headers["X-CSRF-Token"] = CSRF_TOKEN;
    }
    let response;
    try {
      response = await fetch(`${API_BASE}${path}`, init);
    } catch (error) {
      throw new Error("网络开小差了，请检查连接后再试。");
    }
    let data = {};
    try { data = await response.json(); } catch (error) { /* noop */ }
    if (!response.ok || data.success === false) {
      if (response.status === 401) {
        window.location.href = LOCAL_MODE
          ? `login.html?code=${encodeURIComponent(CODE)}`
          : `/teacher/login?code=${encodeURIComponent(CODE)}`;
      }
      throw new Error(data.error || "请求失败，请稍后再试。");
    }
    return data;
  }

  function applyState(data) {
    state.data = data;
    renderShell();
    renderCurrentView();
  }

  async function loadState(initial = false) {
    try {
      const data = await api("/teacher-state");
      state.data = data;
      if (initial && !state.callDisplay && data.calls && data.calls.length) {
        state.callDisplay = {
          name: data.calls[0].student_name,
          overline: "上一次点到",
          hint: "这次会是谁？点击下方按钮，从公平池里抽取。",
        };
      }
      $("loadingState").classList.add("hidden");
      renderShell();
      renderCurrentView();
      return true;
    } catch (error) {
      if (!initial) return false;
      $("loadingState").innerHTML = `
        <div class="load-error">
          <span class="load-error-icon">!</span>
          <h2>课堂暂时没有打开</h2>
          <p>${escapeHtml(error.message)}</p>
          <button class="btn btn-dark" id="retryLoadBtn" type="button">再试一次</button>
        </div>`;
      $("retryLoadBtn")?.addEventListener("click", () => window.location.reload());
      return false;
    }
  }

  // -----------------------------------------------------------------------
  // Shell + navigation
  // -----------------------------------------------------------------------

  function setSidebar(open) {
    $("sidebar").classList.toggle("open", open);
    $("sidebarOverlay").classList.toggle("show", open);
    document.body.classList.toggle("sidebar-open", open);
  }

  function updateViewChrome() {
    const meta = VIEW_META[state.view] || VIEW_META.overview;
    $("viewKicker").textContent = meta.kicker;
    $("viewTitle").textContent = meta.title;
    document.title = `${meta.title} · ${state.data?.classroom?.name || "教师工作台"} · 课间`;
    qsa(".side-nav-item").forEach((item) => item.classList.toggle("active", item.dataset.view === state.view));
    qsa("[data-view-panel]").forEach((panel) => panel.classList.toggle("hidden", panel.dataset.viewPanel !== state.view));
  }

  function switchView(view, options = {}) {
    if (!VIEW_META[view]) return;
    state.view = view;
    updateViewChrome();
    setSidebar(false);
    renderCurrentView();
    if (options.scroll !== false) window.scrollTo({ top: 0, behavior: "smooth" });
    try { history.replaceState(null, "", `#${view}`); } catch (error) { /* file mode */ }
  }

  function renderShell() {
    const data = state.data;
    if (!data) return;
    const classroom = data.classroom;
    $("classChipName").textContent = classroom.name;
    $("classChipCode").textContent = classroom.code;
    $("topClassCode").textContent = classroom.code;
    $("classChipAvatar").textContent = classroom.name.slice(0, 1) || "课";
    $("teacherName").textContent = classroom.teacher_name;
    $("teacherAvatar").textContent = classroom.teacher_name.slice(0, 1) || "师";
    $("topAvatar").textContent = classroom.teacher_name.slice(0, 1) || "师";
    $("demoResetBtn").classList.toggle("hidden", !classroom.is_demo);
    $("joinDialogCode").textContent = classroom.code;
    const joinUrl = LOCAL_MODE
      ? `${new URL("join.html", window.location.href).href}?code=${encodeURIComponent(classroom.code)}`
      : `${window.location.origin}/join?code=${encodeURIComponent(classroom.code)}`;
    $("joinDialogUrl").textContent = joinUrl;
    $("exportCsvLink").href = `/teacher/${encodeURIComponent(classroom.code)}/analytics.csv`;
    $("exportCsvLink").onclick = LOCAL_MODE ? exportAnalyticsCsv : null;

    const openAttendance = data.attendance_sessions.find((item) => item.is_open);
    const openQuiz = data.quizzes.find((item) => item.status === "open");
    const attendanceBadge = $("attendanceNavBadge");
    const quizBadge = $("quizNavBadge");
    attendanceBadge.textContent = openAttendance ? "LIVE" : "";
    attendanceBadge.classList.toggle("hidden", !openAttendance);
    quizBadge.textContent = openQuiz ? "LIVE" : "";
    quizBadge.classList.toggle("hidden", !openQuiz);
  }

  function renderCurrentView() {
    updateViewChrome();
    if (!state.data) return;
    switch (state.view) {
      case "overview": renderOverview(); break;
      case "attendance": renderAttendance(); break;
      case "call": renderCall(); break;
      case "groups": renderGroups(); break;
      case "quiz": renderQuizData(); break;
      case "analytics": renderAnalytics(); break;
      default: break;
    }
  }

  // -----------------------------------------------------------------------
  // Overview
  // -----------------------------------------------------------------------

  function kpiCard({ label, value, note, iconName, tone = "", tag = "" }) {
    return `
      <article class="kpi-card ${tone}">
        <div class="kpi-top">
          <span class="kpi-icon">${icon(iconName)}</span>
          ${tag ? `<span class="kpi-tag">${escapeHtml(tag)}</span>` : ""}
        </div>
        <span class="kpi-label">${escapeHtml(label)}</span>
        <strong class="kpi-value">${escapeHtml(value)}</strong>
        <p class="kpi-note">${escapeHtml(note)}</p>
      </article>`;
  }

  function overviewKpis(analytics) {
    return [
      kpiCard({
        label: "出勤率",
        value: displayPercent(analytics.attendance_rate),
        note: analytics.latest_attendance
          ? `最近一次 ${analytics.latest_attendance.present}/${analytics.latest_attendance.total} 人到课`
          : "还没有签到记录",
        iconName: "attendance",
        tone: "kpi-lime",
        tag: analytics.latest_attendance?.is_open ? "进行中" : "",
      }),
      kpiCard({
        label: "随堂测参与率",
        value: displayPercent(analytics.quiz_participation),
        note: `${analytics.quiz_count} 道题 · ${analytics.total_answers} 次作答`,
        iconName: "quiz",
        tone: "kpi-orange",
      }),
      kpiCard({
        label: "随堂测正确率",
        value: displayPercent(analytics.quiz_accuracy),
        note: `累计答对 ${analytics.total_correct} 题`,
        iconName: "accuracy",
        tone: "kpi-blue",
      }),
      kpiCard({
        label: "综合投入度",
        value: displayPercent(analytics.average_engagement),
        note: `${analytics.student_count} 名学生 · ${analytics.attention_count} 人需关注`,
        iconName: "engagement",
        tone: "kpi-dark",
      }),
    ].join("");
  }

  function renderOverview() {
    const data = state.data;
    const analytics = data.analytics;
    const hour = new Date().getHours();
    const salutation = hour < 11 ? "早上好" : hour < 14 ? "中午好" : hour < 18 ? "下午好" : "晚上好";
    $("overviewGreeting").textContent = `${salutation}，${data.classroom.teacher_name}。`;
    const openAttendance = data.attendance_sessions.find((item) => item.is_open);
    const openQuiz = data.quizzes.find((item) => item.status === "open");
    const liveBits = [];
    if (openAttendance) liveBits.push("签到正在进行");
    if (openQuiz) liveBits.push("有一道随堂题等待作答");
    $("overviewSubline").textContent = liveBits.length
      ? `${data.classroom.name} · ${liveBits.join("，")}。`
      : `${data.classroom.name} · 已有 ${data.students.length} 位同学加入课堂。`;

    $("overviewKpis").innerHTML = overviewKpis(analytics);
    renderOverviewAttendance();
    renderOverviewQuiz();
    renderOverviewTrend();
    renderOverviewActivity();
  }

  function renderOverviewAttendance() {
    const data = state.data;
    const latest = data.attendance_sessions[0];
    const active = data.attendance_sessions.find((item) => item.is_open);
    const container = $("overviewAttendance");
    if (!latest) {
      container.innerHTML = `
        <div class="panel-head">
          <div><span class="panel-kicker">ATTENDANCE SNAPSHOT</span><h3>签到快照</h3></div>
          <span class="pill">未开始</span>
        </div>
        <div class="snapshot-empty">
          <span class="snapshot-empty-icon">${icon("attendance")}</span>
          <div><b>还没有签到记录</b><p>发起一次签到，学生就能在手机上确认到场。</p></div>
          <button class="btn btn-dark btn-sm" type="button" data-jump="attendance">去发起签到 →</button>
        </div>`;
      return;
    }
    const total = data.students.length || 1;
    const rate = clampPercent((latest.present_count / total) * 100);
    container.innerHTML = `
      <div class="panel-head">
        <div><span class="panel-kicker">ATTENDANCE SNAPSHOT</span><h3>${active ? "签到进行中" : "最近一次签到"}</h3></div>
        <span class="pill ${active ? "pill-success" : ""}">${active ? '<span class="live-dot"></span> LIVE' : "已结束"}</span>
      </div>
      <div class="snapshot-metric-line">
        <div class="snapshot-big"><strong>${latest.present_count}<small> / ${data.students.length}</small></strong><span>已签到</span></div>
        <div class="snapshot-code"><span>签到码</span><b>${latest.code}</b></div>
      </div>
      <div class="snapshot-progress"><i style="width:${rate}%"></i></div>
      <div class="snapshot-caption"><span>${escapeHtml(latest.title)}</span><b>${Math.round(rate)}% 已到课</b></div>
      <div class="snapshot-bottom">
        <span class="muted small">${active ? "学生进入课堂后点击“立即签到”。" : `最近一次签到于 ${formatDate(latest.created_at)} 发起。`}</span>
        <button class="text-button" type="button" data-jump="attendance">查看签到面板 →</button>
      </div>`;
  }

  function renderOverviewQuiz() {
    const data = state.data;
    const openQuiz = data.quizzes.find((item) => item.status === "open");
    const container = $("overviewQuiz");
    if (!openQuiz) {
      const latest = data.quizzes[0];
      if (!latest) {
        container.innerHTML = `
          <div class="panel-head">
            <div><span class="panel-kicker">QUIZ SNAPSHOT</span><h3>随堂测</h3></div>
            <span class="pill">未开始</span>
          </div>
          <div class="snapshot-empty">
            <span class="snapshot-empty-icon orange">${icon("quiz")}</span>
            <div><b>今天还没出题</b><p>用一道小测快速摸清学生的掌握情况。</p></div>
            <button class="btn btn-dark btn-sm" type="button" data-jump="quiz">去出题 →</button>
          </div>`;
        return;
      }
      const total = data.students.length || 1;
      const participation = clampPercent((latest.stats.answered / total) * 100);
      container.innerHTML = `
        <div class="panel-head">
          <div><span class="panel-kicker">QUIZ SNAPSHOT</span><h3>最近一道随堂题</h3></div>
          <span class="pill">已收卷</span>
        </div>
        <p class="snapshot-question">${escapeHtml(latest.question)}</p>
        <div class="snapshot-metric-line compact-line">
          <div class="snapshot-big"><strong>${displayPercent(latest.stats.accuracy)}</strong><span>正确率</span></div>
          <div class="snapshot-big"><strong>${latest.stats.answered}<small> / ${data.students.length}</small></strong><span>已作答</span></div>
        </div>
        <div class="snapshot-progress orange"><i style="width:${participation}%"></i></div>
        <div class="snapshot-bottom"><span class="muted small">参与率 ${displayPercent(participation)}</span><button class="text-button" type="button" data-jump="quiz">查看题目记录 →</button></div>`;
      return;
    }
    const total = data.students.length || 1;
    const participation = clampPercent((openQuiz.stats.answered / total) * 100);
    container.innerHTML = `
      <div class="panel-head">
        <div><span class="panel-kicker">QUIZ SNAPSHOT</span><h3>随堂测进行中</h3></div>
        <span class="pill pill-orange"><span class="live-dot"></span> LIVE</span>
      </div>
      <p class="snapshot-question">${escapeHtml(openQuiz.question)}</p>
      <div class="snapshot-metric-line compact-line">
        <div class="snapshot-big"><strong>${openQuiz.stats.answered}<small> / ${data.students.length}</small></strong><span>已作答</span></div>
        <div class="snapshot-big"><strong>${displayPercent(openQuiz.stats.accuracy)}</strong><span>当前正确率</span></div>
      </div>
      <div class="snapshot-progress orange"><i style="width:${participation}%"></i></div>
      <div class="snapshot-bottom"><span class="muted small">还有 ${Math.max(0, data.students.length - openQuiz.stats.answered)} 人未作答</span><button class="text-button" type="button" data-jump="quiz">打开随堂测 →</button></div>`;
  }

  function trendBars(trend) {
    if (!trend.length) return `<div class="empty-inline"><b>还没有数据</b><span>发起一次签到后，这里会出现到课率趋势。</span></div>`;
    return `
      <div class="mini-trend" role="img" aria-label="最近几次签到到课率趋势">
        ${trend.map((item) => `
          <div class="mini-trend-col">
            <span class="mini-trend-value">${Math.round(item.rate)}%</span>
            <div class="mini-trend-track"><i style="height:${Math.max(clampPercent(item.rate), 5)}%"></i></div>
            <span class="mini-trend-label">${formatChipDate(item.created_at)}</span>
          </div>`).join("")}
      </div>`;
  }

  function renderOverviewTrend() {
    const analytics = state.data.analytics;
    $("overviewTrend").innerHTML = trendBars(analytics.attendance_trend);
  }

  function renderOverviewActivity() {
    const data = state.data;
    const events = [];
    data.calls.slice(0, 5).forEach((call) => {
      events.push({ at: call.called_at, type: "call", title: `点名 ${call.student_name}`, note: "随机点名已记录" });
    });
    data.quizzes.slice(0, 4).forEach((quiz) => {
      events.push({
        at: quiz.created_at,
        type: "quiz",
        title: quiz.status === "open" ? "发起了随堂测" : "随堂测已收卷",
        note: quiz.question.length > 23 ? `${quiz.question.slice(0, 23)}…` : quiz.question,
      });
    });
    data.attendance_sessions.slice(0, 4).forEach((session) => {
      events.push({
        at: session.created_at,
        type: "attendance",
        title: session.is_open ? "签到进行中" : "完成一次签到",
        note: `${session.title} · ${session.present_count}/${data.students.length} 人到课`,
      });
    });
    data.group_set?.groups?.slice(0, 1).forEach(() => {
      events.push({ at: data.group_set.created_at, type: "groups", title: "生成了新的分组", note: `${data.group_set.groups.length} 个小组已就绪` });
    });
    events.sort((a, b) => new Date(b.at) - new Date(a.at));
    const top = events.slice(0, 7);
    if (!top.length) {
      $("overviewActivity").innerHTML = `<div class="empty-inline"><b>还没有课堂动态</b><span>发起签到、点名或随堂测后，记录会出现在这里。</span></div>`;
      return;
    }
    const iconMap = { call: "✦", quiz: "?", attendance: "✓", groups: "⌘" };
    $("overviewActivity").innerHTML = top.map((event) => `
      <div class="activity-row">
        <span class="activity-icon ${event.type}">${iconMap[event.type] || "·"}</span>
        <div class="activity-copy"><b>${escapeHtml(event.title)}</b><small>${escapeHtml(event.note)}</small></div>
        <time>${formatTime(event.at)}</time>
      </div>`).join("");
  }

  // -----------------------------------------------------------------------
  // Attendance
  // -----------------------------------------------------------------------

  function renderAttendance() {
    renderAttendanceActive();
    renderAttendanceHistory();
    renderRoster();
    $("rosterCount").textContent = state.data.students.length;
  }

  function renderAttendanceActive() {
    const data = state.data;
    const container = $("attendanceActive");
    const active = data.attendance_sessions.find((item) => item.is_open);
    if (!active) {
      const latest = data.attendance_sessions[0];
      container.innerHTML = `
        <div class="attendance-idle">
          <span class="attendance-idle-icon">${icon("attendance")}</span>
          <div>
            <span class="panel-kicker">NO ACTIVE CHECK-IN</span>
            <h3>现在没有进行中的签到</h3>
            <p>在下方填写标题并生成签到码，学生就能在手机上确认到场。${
              latest ? `上一场 ${escapeHtml(latest.title)} 有 ${latest.present_count}/${data.students.length} 人到课。` : ""
            }</p>
          </div>
        </div>`;
      return;
    }
    const total = data.students.length || 1;
    const rate = clampPercent((active.present_count / total) * 100);
    const presentIds = new Set(active.records.map((record) => record.student_id));
    const rosterButtons = data.students.map((student) => {
      const checked = presentIds.has(student.id);
      return `
        <button class="attendance-student ${checked ? "checked" : ""}" type="button"
                data-toggle-attendance="${active.id}" data-student-id="${student.id}"
                data-student-name="${escapeHtml(student.name)}" aria-pressed="${checked}">
          ${avatarMarkup(student.name, student.id)}
          <span>${escapeHtml(student.name)}</span>
          <i aria-hidden="true">${checked ? "✓" : "+"}</i>
        </button>`;
    }).join("");
    container.innerHTML = `
      <div class="attendance-live-head">
        <div>
          <span class="panel-kicker">LIVE ATTENDANCE</span>
          <h3>${escapeHtml(active.title)}</h3>
          <p>学生进入课堂后，点击“立即签到”。也可以点名字手动补签。</p>
        </div>
        <div class="attendance-code-box"><span>签到码</span><strong>${active.code}</strong></div>
      </div>
      <div class="attendance-progress-row">
        <div class="attendance-count"><strong>${active.present_count}<small> / ${data.students.length}</small></strong><span>已签到</span></div>
        <div class="attendance-progress-wrap">
          <div class="attendance-progress-track"><i style="width:${rate}%"></i></div>
          <div class="attendance-progress-caption"><span>实时到课率</span><b>${Math.round(rate)}%</b></div>
        </div>
      </div>
      <div class="attendance-roster-grid">${rosterButtons || '<div class="empty-inline">名单还是空的，请先导入学生。</div>'}</div>
      <div class="attendance-live-foot">
        <span class="muted small">点击姓名可切换“已到 / 未到”</span>
        <button class="btn btn-light btn-sm" type="button" data-close-attendance="${active.id}">结束签到</button>
      </div>`;
  }

  function renderAttendanceHistory() {
    const data = state.data;
    const sessions = data.attendance_sessions;
    $("attendanceHistoryCount").textContent = sessions.length ? `共 ${sessions.length} 次` : "";
    if (!sessions.length) {
      $("attendanceHistory").innerHTML = `<div class="empty-inline"><b>还没有签到记录</b><span>发起第一场签到后，会在这里留下记录。</span></div>`;
      return;
    }
    $("attendanceHistory").innerHTML = sessions.map((session) => {
      const date = formatDay(session.created_at);
      const rate = data.students.length ? Math.round((session.present_count / data.students.length) * 100) : 0;
      return `
        <div class="history-row">
          <div class="history-date"><b>${date.day}</b><span>${date.month}</span></div>
          <div class="history-copy"><b>${escapeHtml(session.title)}</b><small>${session.is_open ? "进行中" : "已结束"} · ${formatDate(session.closed_at || session.created_at)}</small></div>
          <div class="history-rate"><strong>${session.present_count}<small>/${data.students.length}</small></strong><span>${rate}%</span></div>
        </div>`;
    }).join("");
  }

  function renderRoster() {
    const data = state.data;
    if (!data) return;
    const query = state.rosterSearch.trim().toLowerCase();
    const filtered = data.students.filter((student) => student.name.toLowerCase().includes(query));
    if (!data.students.length) {
      $("rosterList").innerHTML = `<div class="empty-inline"><b>名单为空</b><span>点右上角“导入学生名单”，或让学生凭课堂码加入。</span></div>`;
      return;
    }
    if (!filtered.length) {
      $("rosterList").innerHTML = `<div class="empty-inline"><b>没有找到这个姓名</b><span>换个关键词试试。</span></div>`;
      return;
    }
    const active = data.attendance_sessions.find((item) => item.is_open);
    const presentIds = active ? new Set(active.records.map((record) => record.student_id)) : null;
    $("rosterList").innerHTML = filtered.map((student) => `
      <div class="roster-item">
        ${avatarMarkup(student.name, student.id)}
        <div><b>${escapeHtml(student.name)}</b><small>${formatChipDate(student.joined_at)} 加入</small></div>
        ${presentIds ? `<i class="roster-status ${presentIds.has(student.id) ? "present" : ""}" title="${presentIds.has(student.id) ? "已签到" : "未签到"}"></i>` : ""}
      </div>`).join("");
  }

  // -----------------------------------------------------------------------
  // Random call
  // -----------------------------------------------------------------------

  function getCallScope() {
    return qs('input[name="callScope"]:checked')?.value || "all";
  }

  function getCallPool(scope, fair) {
    const data = state.data;
    const counts = new Map(data.analytics.students.map((item) => [item.student_id, item.call_count]));
    let eligible = data.students.slice();
    if (scope === "present") {
      const latest = data.attendance_sessions[0];
      const presentIds = new Set(latest ? latest.records.map((record) => record.student_id) : []);
      eligible = eligible.filter((student) => presentIds.has(student.id));
    }
    const baseCount = eligible.length;
    if (fair && eligible.length) {
      const lowest = Math.min(...eligible.map((student) => counts.get(student.id) || 0));
      eligible = eligible.filter((student) => (counts.get(student.id) || 0) === lowest);
    }
    return { eligible, baseCount, counts };
  }

  function updateCallPoolInfo() {
    if (!state.data) return;
    const scope = getCallScope();
    const fair = $("callFair").checked;
    const { eligible, baseCount } = getCallPool(scope, fair);
    const scopeName = scope === "present" ? "已签到同学" : "全班同学";
    $("callPoolCount").textContent = eligible.length;
    $("callPoolTag").textContent = `${scopeName} · ${baseCount} 人`;
    $("callPoolNote").textContent = fair
      ? eligible.length < baseCount
        ? `均衡模式已把范围收窄到当前被点次数最少的 ${eligible.length} 位同学。`
        : `均衡模式下，将从被点名次数最少的同学中抽取。`
      : "每次都会从当前范围中独立随机抽取。";
    $("callButton").disabled = state.spinning || eligible.length === 0;
  }

  function updateCallResult() {
    if (!state.data) return;
    const display = state.callDisplay;
    const result = $("callResult");
    if (!display) {
      result.innerHTML = '<span class="call-placeholder">?</span>';
      $("callOverline").textContent = "准备好了吗？";
      $("callHint").textContent = "选择范围和模式，然后点击“开始点名”。";
      return;
    }
    result.innerHTML = `<span>${escapeHtml(display.name)}</span>`;
    result.classList.toggle("long-name", display.name.length > 4);
    $("callOverline").textContent = display.overline;
    $("callHint").textContent = display.hint;
  }

  function renderCall() {
    const data = state.data;
    updateCallPoolInfo();
    updateCallResult();

    const countMap = new Map(data.analytics.students.map((item) => [item.student_id, item.call_count]));
    const recent = data.calls.slice(0, 8);
    $("callHistory").innerHTML = recent.length ? recent.map((call) => `
      <div class="call-history-row">
        ${avatarMarkup(call.student_name, call.student_id)}
        <div><b>${escapeHtml(call.student_name)}</b><small>${formatTime(call.called_at)}</small></div>
        <span class="call-count-tag">第 ${(countMap.get(call.student_id) || 0)} 次</span>
      </div>`).join("") : `<div class="empty-inline"><b>还没有点名记录</b><span>第一次点名会出现在这里。</span></div>`;

    const sorted = data.analytics.students.slice().sort((a, b) => a.call_count - b.call_count || a.name.localeCompare(b.name, "zh-CN"));
    const lowest = sorted.length ? sorted[0].call_count : 0;
    $("callFairness").innerHTML = sorted.length ? sorted.map((student) => `
      <div class="fairness-row ${student.call_count === lowest ? "next-up" : ""}">
        ${avatarMarkup(student.name, student.student_id)}
        <span>${escapeHtml(student.name)}</span>
        <i class="fairness-meter"><b style="width:${clampPercent((student.call_count / Math.max(1, ...sorted.map((item) => item.call_count))) * 100)}%"></b></i>
        <strong>${student.call_count} 次</strong>
      </div>`).join("") : `<div class="empty-inline"><b>还没有学生</b><span>请先导入名单。</span></div>`;
  }

  async function performCall() {
    if (state.spinning) return;
    if (!state.data) return;
    const scope = getCallScope();
    const fair = $("callFair").checked;
    const { eligible, baseCount } = getCallPool(scope, fair);
    if (!eligible.length) {
      showToast(scope === "present" ? "还没有已签到的同学，或者当前范围内无人。" : "名单为空，请先导入学生。", "error");
      return;
    }
    state.spinning = true;
    const button = $("callButton");
    setBusy(button, true, "正在抽取");
    const stage = $("callStagePanel");
    const result = $("callResult");
    stage.classList.add("is-spinning");
    $("callOverline").textContent = "正在抽取…";
    $("callHint").textContent = scope === "present" ? "从已签到的同学里寻找幸运儿" : "从全班同学里寻找幸运儿";
    result.classList.remove("long-name");
    let cursor = 0;
    const interval = setInterval(() => {
      const name = eligible[cursor % eligible.length].name;
      result.innerHTML = `<span>${escapeHtml(name)}</span>`;
      cursor += 1;
    }, 80);
    try {
      const [response] = await Promise.all([
        api("/call", { method: "POST", body: { scope, fair } }),
        new Promise((resolve) => setTimeout(resolve, 1250)),
      ]);
      clearInterval(interval);
      state.spinning = false;
      state.data = response.state;
      state.callDisplay = {
        name: response.called.student_name,
        overline: "本次点到",
        hint: `从${response.scope}的 ${response.base_pool_size} 人中抽取${
          response.fair ? `，当前公平池 ${response.pool_size} 人` : ""
        }。`,
      };
      stage.classList.remove("is-spinning");
      renderShell();
      renderCall();
      setBusy(button, false);
      showToast(`已记录点名：${response.called.student_name}`);
    } catch (error) {
      clearInterval(interval);
      state.spinning = false;
      stage.classList.remove("is-spinning");
      setBusy(button, false);
      updateCallResult();
      updateCallPoolInfo();
      showToast(error.message, "error");
    }
  }

  // -----------------------------------------------------------------------
  // Groups
  // -----------------------------------------------------------------------

  function renderGroups() {
    const data = state.data;
    const groupSet = data.group_set;
    const head = $("groupsResultHead");
    const grid = $("groupGrid");
    if (!groupSet) {
      head.innerHTML = "";
      grid.innerHTML = `
        <div class="empty-groups">
          <span class="empty-groups-icon">⌘</span>
          <h3>还没有分组</h3>
          <p>选好每组人数和范围，点击“重新智能分组”，让系统帮你均衡组队。</p>
        </div>`;
      return;
    }
    const memberCount = groupSet.groups.reduce((sum, group) => sum + group.members.length, 0);
    head.innerHTML = `
      <div><h3>最新分组 · ${groupSet.groups.length} 组</h3>
      <p>${formatDate(groupSet.created_at)} 生成 · ${groupSet.source === "present" ? "按最新签到出席同学" : "按全班同学"} · 共 ${memberCount} 人</p></div>
      <span class="pill pill-lime">名单随机且均衡</span>`;
    grid.innerHTML = groupSet.groups.map((group, index) => `
      <article class="group-card group-tone-${index % 6}">
        <div class="group-card-head">
          <span class="group-number">${String(group.position).padStart(2, "0")}</span>
          <span class="group-count">${group.members.length} 人</span>
        </div>
        <h3>${escapeHtml(group.name)}</h3>
        <div class="group-members">
          ${group.members.map((member) => `<span class="group-member">${avatarMarkup(member.name, member.id)}<span>${escapeHtml(member.name)}</span></span>`).join("")}
        </div>
      </article>`).join("");
  }

  async function createGroups() {
    const sizeInput = $("groupSizeInput");
    const size = Number.parseInt(sizeInput.value, 10);
    if (!Number.isInteger(size) || size < 2 || size > 8) {
      showToast("每组人数需在 2–8 人之间。", "error");
      sizeInput.focus();
      return;
    }
    const source = qs('input[name="groupSource"]:checked')?.value || "all";
    const button = $("createGroupsBtn");
    setBusy(button, true, "正在分组…");
    try {
      const response = await api("/groups", { method: "POST", body: { size, source } });
      state.data = response.state;
      renderShell();
      renderGroups();
      setBusy(button, false);
      showToast(`已生成 ${response.state.group_set.groups.length} 个小组`);
      window.setTimeout(() => $("groupsResultHead").scrollIntoView({ behavior: "smooth", block: "start" }), 80);
    } catch (error) {
      setBusy(button, false);
      showToast(error.message, "error");
    }
  }

  // -----------------------------------------------------------------------
  // Quiz
  // -----------------------------------------------------------------------

  function letterAt(index) {
    return String.fromCharCode(65 + index);
  }

  function renderQuizOptions() {
    return `<div class="quiz-option-row">
      <label class="correct-radio" title="设为正确答案"><input type="radio" name="quizCorrect" value="0" checked><span></span></label>
      <span class="option-letter">A</span>
      <input class="quiz-option-input" type="text" maxlength="120" placeholder="选项 A" autocomplete="off" aria-label="选项 A">
      <button class="remove-option-btn" type="button" title="移除选项" aria-label="移除选项" disabled>×</button>
    </div>
    <div class="quiz-option-row">
      <label class="correct-radio" title="设为正确答案"><input type="radio" name="quizCorrect" value="1"><span></span></label>
      <span class="option-letter">B</span>
      <input class="quiz-option-input" type="text" maxlength="120" placeholder="选项 B" autocomplete="off" aria-label="选项 B">
      <button class="remove-option-btn" type="button" title="移除选项" aria-label="移除选项">×</button>
    </div>
    <div class="quiz-option-row">
      <label class="correct-radio" title="设为正确答案"><input type="radio" name="quizCorrect" value="2"><span></span></label>
      <span class="option-letter">C</span>
      <input class="quiz-option-input" type="text" maxlength="120" placeholder="选项 C" autocomplete="off" aria-label="选项 C">
      <button class="remove-option-btn" type="button" title="移除选项" aria-label="移除选项">×</button>
    </div>
    <div class="quiz-option-row">
      <label class="correct-radio" title="设为正确答案"><input type="radio" name="quizCorrect" value="3"><span></span></label>
      <span class="option-letter">D</span>
      <input class="quiz-option-input" type="text" maxlength="120" placeholder="选项 D" autocomplete="off" aria-label="选项 D">
      <button class="remove-option-btn" type="button" title="移除选项" aria-label="移除选项">×</button>
    </div>`;
  }

  function updateQuizOptionControls() {
    const rows = qsa(".quiz-option-row", $("quizOptions"));
    rows.forEach((row, index) => {
      row.querySelector(".option-letter").textContent = letterAt(index);
      const input = row.querySelector(".quiz-option-input");
      input.placeholder = `选项 ${letterAt(index)}`;
      input.setAttribute("aria-label", `选项 ${letterAt(index)}`);
      const radio = row.querySelector('input[type="radio"]');
      radio.value = String(index);
      row.querySelector(".remove-option-btn").disabled = rows.length <= 2;
    });
    $("addQuizOptionBtn").disabled = rows.length >= 4;
  }

  function cleanQuizBuilder() {
    $("quizQuestion").value = "";
    $("quizQuestionCount").textContent = "0 / 300";
    $("quizOptions").innerHTML = renderQuizOptions();
    updateQuizOptionControls();
    $("quizError").classList.add("hidden");
  }

  function quizOptionRowsHtml(quiz, includeCorrect = true) {
    return quiz.options.map((option, index) => {
      const count = quiz.stats.distribution[index] || 0;
      const percent = quiz.stats.answered ? Math.round((count / quiz.stats.answered) * 100) : 0;
      const isCorrect = index === quiz.correct_index;
      return `
        <div class="quiz-answer-row ${isCorrect && includeCorrect ? "correct" : ""}">
          <span class="quiz-letter">${letterAt(index)}</span>
          <div class="quiz-answer-main">
            <div class="quiz-answer-copy"><b>${escapeHtml(option)}</b>${isCorrect && includeCorrect ? '<span class="correct-mark">✓ 正确答案</span>' : ""}</div>
            <div class="quiz-answer-bar"><i style="width:${percent}%"></i></div>
          </div>
          <div class="quiz-answer-num"><b>${count}</b><span>${percent}%</span></div>
        </div>`;
    }).join("");
  }

  function renderQuizData() {
    const data = state.data;
    const active = data.quizzes.find((quiz) => quiz.status === "open");
    const activePanel = $("quizActive");
    if (active) {
      const participation = data.students.length ? clampPercent((active.stats.answered / data.students.length) * 100) : 0;
      activePanel.innerHTML = `
        <article class="quiz-live-card">
          <div class="quiz-live-head">
            <div>
              <span class="live-quiz-label"><i class="live-dot"></i> LIVE · 学生端正在作答</span>
              <h3>${escapeHtml(active.question)}</h3>
            </div>
            <button class="btn btn-light btn-sm" type="button" data-close-quiz="${active.id}">收卷并公布答案</button>
          </div>
          <div class="quiz-live-progress-row">
            <div class="quiz-live-stat"><strong>${active.stats.answered}<small> / ${data.students.length}</small></strong><span>已作答</span></div>
            <div class="quiz-live-stat"><strong>${displayPercent(active.stats.accuracy)}</strong><span>当前正确率</span></div>
            <div class="quiz-live-progress"><i style="width:${participation}%"></i></div>
          </div>
          <div class="quiz-answer-list">${quizOptionRowsHtml(active)}</div>
        </article>`;
    } else {
      const latest = data.quizzes[0];
      activePanel.innerHTML = `<div class="quiz-idle-banner">
        <span class="quiz-idle-icon">?</span>
        <div><b>当前没有进行中的随堂题</b><p>${latest ? `最近一题：${escapeHtml(latest.question)}` : "在左侧写一道题，发布后学生端会立即收到。"}</p></div>
      </div>`;
    }

    const closed = data.quizzes.filter((quiz) => quiz.status === "closed");
    $("quizCountLabel").textContent = data.quizzes.length ? `共 ${data.quizzes.length} 道题` : "";
    const historyPanel = $("quizHistory");
    if (!closed.length) {
      historyPanel.innerHTML = `<div class="empty-inline"><b>还没有已收卷的题目</b><span>随堂测收卷后，答题统计会保存在这里。</span></div>`;
    } else {
      historyPanel.innerHTML = closed.map((quiz) => `
        <article class="quiz-history-card">
          <div class="quiz-history-top">
            <span class="pill">已收卷</span>
            <span class="quiz-history-date">${formatTime(quiz.closed_at || quiz.created_at)}</span>
          </div>
          <h4>${escapeHtml(quiz.question)}</h4>
          <div class="quiz-history-stats">
            <span>参与 <b>${quiz.stats.answered}/${data.students.length}</b></span>
            <span>正确率 <b>${displayPercent(quiz.stats.accuracy)}</b></span>
          </div>
          <details class="quiz-detail">
            <summary>查看选项分布</summary>
            <div class="quiz-answer-list compact-list">${quizOptionRowsHtml(quiz)}</div>
          </details>
        </article>`).join("");
    }
  }

  async function createQuiz() {
    const errorBox = $("quizError");
    errorBox.classList.add("hidden");
    const question = $("quizQuestion").value.trim();
    const rows = qsa(".quiz-option-row", $("quizOptions"));
    const options = rows.map((row) => row.querySelector(".quiz-option-input").value.trim());
    const checked = rows.findIndex((row) => row.querySelector('input[type="radio"]').checked);
    let message = "";
    if (question.length < 2) message = "先把题目写完整吧。";
    else if (options.some((option) => !option)) message = "每个选项都需要填写内容。";
    else if (new Set(options).size !== options.length) message = "选项内容不能重复。";
    else if (checked < 0) message = "请点击左侧圆点，选择正确答案。";
    if (message) {
      errorBox.textContent = message;
      errorBox.classList.remove("hidden");
      if (question.length < 2) $("quizQuestion").focus();
      else if (options.some((option) => !option)) rows[options.findIndex((option) => !option)]?.querySelector(".quiz-option-input").focus();
      return;
    }
    const button = $("createQuizBtn");
    setBusy(button, true, "正在发布…");
    try {
      const response = await api("/quizzes", { method: "POST", body: { question, options, correct_index: checked } });
      state.data = response.state;
      cleanQuizBuilder();
      renderShell();
      renderCurrentView();
      setBusy(button, false);
      showToast("题目已发布，学生端实时可见。");
    } catch (error) {
      setBusy(button, false);
      errorBox.textContent = error.message;
      errorBox.classList.remove("hidden");
    }
  }

  async function closeQuiz(quizId, button) {
    setBusy(button, true, "收卷中…");
    try {
      const response = await api(`/quizzes/${quizId}/close`, { method: "POST" });
      state.data = response.state;
      renderShell();
      renderCurrentView();
      showToast("已收卷，学生端会显示正确答案。");
    } catch (error) {
      setBusy(button, false);
      showToast(error.message, "error");
    }
  }

  // -----------------------------------------------------------------------
  // Analytics
  // -----------------------------------------------------------------------

  function analyticsKpis(analytics) {
    return [
      kpiCard({
        label: "班级平均出勤率", value: displayPercent(analytics.attendance_rate),
        note: `${analytics.session_count} 次签到 · ${analytics.student_count} 名学生`, iconName: "attendance", tone: "kpi-lime",
      }),
      kpiCard({
        label: "答题参与率", value: displayPercent(analytics.quiz_participation),
        note: `${analytics.quiz_count} 道题 · ${analytics.total_answers} 次作答`, iconName: "quiz", tone: "kpi-orange",
      }),
      kpiCard({
        label: "平均正确率", value: displayPercent(analytics.quiz_accuracy),
        note: `累计答对 ${analytics.total_correct} 题`, iconName: "accuracy", tone: "kpi-blue",
      }),
      kpiCard({
        label: "需要关注", value: `${analytics.attention_count} 人`,
        note: analytics.attention_count ? "综合投入度低于 60%" : "目前没有需重点关注的学生", iconName: "attention", tone: "kpi-dark",
      }),
    ].join("");
  }

  function renderAnalyticsChart(analytics) {
    const trend = analytics.attendance_trend;
    $("attendanceChartAside").textContent = trend.length ? `平均 ${displayPercent(analytics.attendance_rate)}` : "";
    const chart = $("attendanceChart");
    if (!trend.length) {
      chart.innerHTML = `<div class="empty-inline tall"><b>还没有签到数据</b><span>完成签到后，这里会生成班级出勤趋势图。</span></div>`;
      return;
    }
    const niceMax = 100;
    chart.innerHTML = `
      <div class="attendance-chart" role="img" aria-label="每次签到的到课率柱状图">
        <div class="chart-y-labels"><span>100%</span><span>75%</span><span>50%</span><span>25%</span><span>0</span></div>
        <div class="chart-area">
          <div class="chart-grid-lines"><i></i><i></i><i></i><i></i><i></i></div>
          <div class="chart-columns">
            ${trend.map((item) => `
              <div class="chart-column">
                <div class="chart-bar-zone"><div class="chart-bar" style="height:${Math.max(4, clampPercent((item.rate / niceMax) * 100))}%"><span>${Math.round(item.rate)}%</span></div></div>
                <div class="chart-label"><b>${formatChipDate(item.created_at)}</b><small>${item.present}/${item.total}</small></div>
              </div>`).join("")}
          </div>
        </div>
      </div>`;
  }

  function renderQuizChart(analytics) {
    const items = analytics.quiz_trend;
    $("quizChartAside").textContent = items.length ? `${items.length} 道题` : "";
    const container = $("quizChart");
    if (!items.length) {
      container.innerHTML = `<div class="empty-inline tall"><b>还没有随堂测数据</b><span>发布并完成一道随堂题后，这里会显示参与率与正确率。</span></div>`;
      return;
    }
    container.innerHTML = items.map((item, index) => `
      <div class="quiz-trend-row">
        <div class="quiz-trend-label"><span class="quiz-trend-index">Q${index + 1}</span><b title="${escapeHtml(item.question)}">${escapeHtml(item.question.length > 22 ? `${item.question.slice(0, 22)}…` : item.question)}</b></div>
        <div class="quiz-trend-metrics">
          <div class="quiz-trend-metric"><span>参与 ${Math.round(item.participation)}%</span><i><b style="width:${clampPercent(item.participation)}%"></b></i></div>
          <div class="quiz-trend-metric accuracy"><span>正确 ${Math.round(item.accuracy)}%</span><i><b style="width:${clampPercent(item.accuracy)}%"></b></i></div>
        </div>
      </div>`).join("");
  }

  function filteredAnalyticsStudents() {
    const analytics = state.data.analytics;
    const query = state.analyticsSearch.trim().toLowerCase();
    return analytics.students.filter((student) => {
      const matchesFilter = state.analyticsFilter === "all" || student.status === state.analyticsFilter;
      const matchesQuery = student.name.toLowerCase().includes(query);
      return matchesFilter && matchesQuery;
    });
  }

  function renderAnalyticsTable() {
    const students = filteredAnalyticsStudents();
    const body = $("analyticsTableBody");
    const empty = $("analyticsTableEmpty");
    empty.classList.toggle("hidden", students.length > 0);
    body.innerHTML = students.map((student) => `
      <tr>
        <td><div class="table-student">${avatarMarkup(student.name, student.student_id)}<div><b>${escapeHtml(student.name)}</b><small>${student.attendance_count} 次签到 · ${student.answered_count} 次作答</small></div></div></td>
        <td><div class="table-metric"><span>${displayPercent(student.attendance_rate)}</span><i><b style="width:${clampPercent(student.attendance_rate)}%"></b></i></div></td>
        <td><div class="table-metric"><span>${displayPercent(student.quiz_participation)}</span><i><b style="width:${clampPercent(student.quiz_participation)}%"></b></i></div></td>
        <td><div class="table-metric"><span>${displayPercent(student.accuracy)}</span><i><b class="orange" style="width:${clampPercent(student.accuracy)}%"></b></i></div></td>
        <td><span class="call-total">${student.call_count} 次</span></td>
        <td><div class="table-engagement"><strong>${displayPercent(student.engagement)}</strong><i><b style="width:${clampPercent(student.engagement)}%"></b></i></div></td>
        <td><span class="status-pill ${student.status}">${statusLabel(student.status)}</span></td>
      </tr>`).join("");
    qsa(".filter-chip").forEach((chip) => chip.classList.toggle("active", chip.dataset.studentFilter === state.analyticsFilter));
  }

  function renderInsights(analytics) {
    const top = analytics.top_students;
    const attention = analytics.students.filter((item) => item.status === "attention").slice(0, 4);
    const actions = [];
    if (analytics.attendance_rate && analytics.attendance_rate < 85) actions.push("出勤率低于 85%，建议确认是否有固定缺勤时段。");
    if (analytics.quiz_accuracy && analytics.quiz_accuracy < 65) actions.push("平均正确率低于 65%，可重新讲评错误率最高的题目。");
    if (analytics.quiz_participation && analytics.quiz_participation < 70) actions.push("答题参与率低于 70%，下一题可提醒未提交的同学。");
    if (!actions.length) actions.push("整体参与情况良好，继续保持当前的课堂互动节奏。");
    $("insightGrid").innerHTML = `
      <article class="insight-card top-students">
        <span class="insight-kicker">TOP ENGAGEMENT</span>
        <h3>表现亮眼的同学</h3>
        <div class="insight-people">
          ${top.length ? top.map((student, index) => `<div class="insight-person">${index === 0 ? '<span class="insight-crown">✦</span>' : `<span class="insight-rank">${index + 1}</span>`}${avatarMarkup(student.name, student.student_id)}<span><b>${escapeHtml(student.name)}</b><small>综合投入度 ${displayPercent(student.engagement)}</small></span></div>`).join("") : '<span class="muted small">暂无数据</span>'}
        </div>
      </article>
      <article class="insight-card attention-card">
        <span class="insight-kicker">NEEDS ATTENTION</span>
        <h3>${attention.length ? `有 ${analytics.attention_count} 位同学需要关注` : "目前大家都在节奏里"}</h3>
        <div class="attention-people">
          ${attention.length ? attention.map((student) => `<span class="attention-person">${escapeHtml(student.name)} <b>${displayPercent(student.engagement)}</b></span>`).join("") : '<span class="muted small">没有综合投入度低于 60% 的同学。</span>'}
        </div>
        <p class="insight-action">${escapeHtml(actions[0])}</p>
      </article>`;
  }

  function exportAnalyticsCsv(event) {
    if (event) event.preventDefault();
    if (!state.data) return;
    const students = state.data.analytics.students;
    const statusLabels = { excellent: "积极", steady: "平稳", attention: "需关注" };
    const rows = [
      ["姓名", "签到次数", "签到率(%)", "答题次数", "答题参与率(%)", "答对次数", "正确率(%)", "被点名次数", "综合投入度(%)", "状态"],
      ...students.map((student) => [
        csvSafeCell(student.name),
        student.attendance_count,
        student.attendance_rate,
        student.answered_count,
        student.quiz_participation,
        student.correct_count,
        student.accuracy,
        student.call_count,
        student.engagement,
        csvSafeCell(statusLabels[student.status] || student.status),
      ]),
    ];
    const csv = "\ufeff" + rows.map((row) => row.map((cell) => `"${String(cell).replaceAll('"', '""')}"`).join(",")).join("\r\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${state.data.classroom.name}-学情报告.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    showToast("学情报告已导出");
  }

  function renderAnalytics() {
    const analytics = state.data.analytics;
    $("analyticsKpis").innerHTML = analyticsKpis(analytics);
    renderAnalyticsChart(analytics);
    renderQuizChart(analytics);
    renderAnalyticsTable();
    renderInsights(analytics);
  }

  // -----------------------------------------------------------------------
  // Dialogs + clipboard
  // -----------------------------------------------------------------------

  function openDialog(dialog) {
    if (!dialog.open) dialog.showModal();
    document.body.classList.add("no-scroll");
  }

  function closeDialog(dialog) {
    if (dialog.open) dialog.close();
    document.body.classList.remove("no-scroll");
  }

  async function copyText(text) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (error) {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.style.position = "fixed";
      textarea.style.opacity = "0";
      document.body.appendChild(textarea);
      textarea.select();
      let ok = false;
      try { ok = document.execCommand("copy"); } catch (fallbackError) { ok = false; }
      textarea.remove();
      return ok;
    }
  }

  // -----------------------------------------------------------------------
  // Event binding
  // -----------------------------------------------------------------------

  function bindEvents() {
    qsa(".side-nav-item").forEach((item) => {
      item.addEventListener("click", () => switchView(item.dataset.view));
    });
    document.addEventListener("click", (event) => {
      const jump = event.target.closest("[data-jump]");
      if (jump) {
        event.preventDefault();
        switchView(jump.dataset.jump);
      }
    });

    $("mobileMenuBtn").addEventListener("click", () => setSidebar(true));
    $("sidebarClose").addEventListener("click", () => setSidebar(false));
    $("sidebarOverlay").addEventListener("click", () => setSidebar(false));

    $("refreshBtn").addEventListener("click", async () => {
      const button = $("refreshBtn");
      button.classList.add("is-spinning");
      const ok = await loadState(false);
      button.classList.remove("is-spinning");
      showToast(ok ? "课堂数据已刷新" : "刷新失败，请稍后再试", ok ? "success" : "error");
    });

    $("logoutBtn").addEventListener("click", async () => {
      try {
        await fetch("/api/teacher/logout", {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-CSRF-Token": CSRF_TOKEN },
        });
      } catch (error) { /* noop */ }
      window.location.href = LOCAL_MODE ? "index.html" : "/teacher/login";
    });

    $("demoResetBtn").addEventListener("click", async () => {
      if (!window.confirm("确定要重置演示课堂的数据吗？签到、题目、分组和点名记录会恢复到初始状态。")) return;
      const button = $("demoResetBtn");
      setBusy(button, true, "正在重置…");
      try {
        const response = await fetch("/api/demo/reset", {
          method: "POST",
          credentials: "same-origin",
          headers: { "X-CSRF-Token": CSRF_TOKEN },
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || !data.success) throw new Error(data.error || "重置失败");
        state.callDisplay = null;
        state.analyticsFilter = "all";
        state.analyticsSearch = "";
        await loadState(false);
        switchView("overview");
        showToast("演示数据已恢复初始状态");
      } catch (error) {
        showToast(error.message || "重置失败", "error");
      } finally {
        setBusy(button, false);
      }
    });

    $("joinClassBtn").addEventListener("click", () => openDialog($("joinDialog")));
    $("importRosterBtn").addEventListener("click", () => {
      $("rosterError").classList.add("hidden");
      $("rosterNamesInput").value = "";
      openDialog($("rosterDialog"));
      setTimeout(() => $("rosterNamesInput").focus(), 80);
    });

    qsa("dialog [data-close-dialog]").forEach((button) => {
      button.addEventListener("click", () => closeDialog(button.closest("dialog")));
    });
    qsa("dialog").forEach((dialog) => {
      dialog.addEventListener("close", () => document.body.classList.remove("no-scroll"));
      dialog.addEventListener("click", (event) => {
        const rect = dialog.getBoundingClientRect();
        const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
        if (!inside) closeDialog(dialog);
      });
    });

    $("copyJoinCodeBtn").addEventListener("click", async () => {
      const ok = await copyText($("joinDialogCode").textContent.trim());
      showToast(ok ? "课堂码已复制" : "复制失败，请手动复制", ok ? "success" : "error");
    });
    $("copyJoinUrlBtn").addEventListener("click", async () => {
      const ok = await copyText($("joinDialogUrl").textContent.trim());
      showToast(ok ? "学生入口链接已复制" : "复制失败，请手动复制", ok ? "success" : "error");
    });

    $("rosterForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const errorBox = $("rosterError");
      errorBox.classList.add("hidden");
      const students = $("rosterNamesInput").value.trim();
      if (!students) {
        errorBox.textContent = "请输入至少一名学生的姓名。";
        errorBox.classList.remove("hidden");
        return;
      }
      const button = $("rosterSubmitBtn");
      setBusy(button, true, "正在添加…");
      try {
        const response = await api("/students", { method: "POST", body: { students } });
        state.data = response.state;
        setBusy(button, false);
        closeDialog($("rosterDialog"));
        renderShell();
        renderCurrentView();
        const skipped = response.skipped?.length || 0;
        showToast(`已添加 ${response.added} 名学生${skipped ? `，跳过 ${skipped} 个已有姓名` : ""}`);
      } catch (error) {
        setBusy(button, false);
        errorBox.textContent = error.message;
        errorBox.classList.remove("hidden");
      }
    });

    $("rosterSearchInput").addEventListener("input", (event) => {
      state.rosterSearch = event.target.value;
      renderRoster();
    });

    $("startAttendanceForm").addEventListener("submit", async (event) => {
      event.preventDefault();
      const title = $("attendanceTitleInput").value.trim() || "随堂签到";
      const button = $("startAttendanceBtn");
      setBusy(button, true, "正在生成…");
      try {
        const response = await api("/attendance/start", { method: "POST", body: { title } });
        state.data = response.state;
        $("attendanceTitleInput").value = "";
        setBusy(button, false);
        renderShell();
        renderCurrentView();
        showToast("签到已发起，把签到码告诉学生吧。");
        window.setTimeout(() => $("attendanceActive").scrollIntoView({ behavior: "smooth", block: "start" }), 80);
      } catch (error) {
        setBusy(button, false);
        showToast(error.message, "error");
      }
    });

    $("attendanceActive").addEventListener("click", async (event) => {
      const toggle = event.target.closest("[data-toggle-attendance]");
      if (toggle) {
        if (toggle.disabled) return;
        const sessionId = toggle.dataset.toggleAttendance;
        const studentId = toggle.dataset.studentId;
        const wasPresent = toggle.classList.contains("checked");
        toggle.disabled = true;
        toggle.classList.add("updating");
        try {
          const response = await api(`/attendance/${sessionId}/students/${studentId}`, {
            method: "POST", body: { present: !wasPresent },
          });
          state.data = response.state;
          renderShell();
          renderCurrentView();
          showToast(!wasPresent ? `已将 ${toggle.dataset.studentName} 标记为已到` : `已取消 ${toggle.dataset.studentName} 的签到`);
        } catch (error) {
          toggle.disabled = false;
          toggle.classList.remove("updating");
          showToast(error.message, "error");
        }
        return;
      }
      const closeButton = event.target.closest("[data-close-attendance]");
      if (closeButton) {
        setBusy(closeButton, true, "正在结束…");
        try {
          const response = await api(`/attendance/${closeButton.dataset.closeAttendance}/close`, { method: "POST" });
          state.data = response.state;
          renderShell();
          renderCurrentView();
          showToast("签到已结束，结果已保存。");
        } catch (error) {
          setBusy(closeButton, false);
          showToast(error.message, "error");
        }
      }
    });

    qsa('input[name="callScope"]').forEach((input) => input.addEventListener("change", updateCallPoolInfo));
    $("callFair").addEventListener("change", updateCallPoolInfo);
    $("callButton").addEventListener("click", performCall);

    $("groupSizeMinus").addEventListener("click", () => {
      const input = $("groupSizeInput");
      input.value = Math.max(2, (Number.parseInt(input.value, 10) || 4) - 1);
    });
    $("groupSizePlus").addEventListener("click", () => {
      const input = $("groupSizeInput");
      input.value = Math.min(8, (Number.parseInt(input.value, 10) || 4) + 1);
    });
    $("createGroupsBtn").addEventListener("click", createGroups);

    $("quizOptions").addEventListener("click", (event) => {
      const removeButton = event.target.closest(".remove-option-btn");
      if (!removeButton) return;
      const rows = qsa(".quiz-option-row", $("quizOptions"));
      if (rows.length <= 2) return;
      const row = removeButton.closest(".quiz-option-row");
      const currentIndex = rows.indexOf(row);
      const checked = qs('input[name="quizCorrect"]:checked', $("quizOptions"));
      row.remove();
      if (checked && checked.closest(".quiz-option-row") === row) {
        qs('input[name="quizCorrect"]', $("quizOptions"))?.setAttribute("checked", "checked");
        const first = qs('input[name="quizCorrect"]', $("quizOptions"));
        if (first) first.checked = true;
      }
      if (currentIndex >= 0) updateQuizOptionControls();
    });

    $("addQuizOptionBtn").addEventListener("click", () => {
      const container = $("quizOptions");
      if (container.children.length >= 4) return;
      const index = container.children.length;
      const row = document.createElement("div");
      row.className = "quiz-option-row";
      row.innerHTML = `
        <label class="correct-radio" title="设为正确答案"><input type="radio" name="quizCorrect" value="${index}"><span></span></label>
        <span class="option-letter">${letterAt(index)}</span>
        <input class="quiz-option-input" type="text" maxlength="120" placeholder="选项 ${letterAt(index)}" autocomplete="off" aria-label="选项 ${letterAt(index)}">
        <button class="remove-option-btn" type="button" title="移除选项" aria-label="移除选项">×</button>`;
      container.appendChild(row);
      updateQuizOptionControls();
      row.querySelector("input.quiz-option-input").focus();
    });

    $("quizQuestion").addEventListener("input", (event) => {
      $("quizQuestionCount").textContent = `${event.target.value.length} / 300`;
    });
    $("quizForm").addEventListener("submit", (event) => {
      event.preventDefault();
      createQuiz();
    });
    $("quizActive").addEventListener("click", (event) => {
      const closeButton = event.target.closest("[data-close-quiz]");
      if (closeButton) closeQuiz(Number(closeButton.dataset.closeQuiz), closeButton);
    });

    qsa(".filter-chip").forEach((chip) => {
      chip.addEventListener("click", () => {
        state.analyticsFilter = chip.dataset.studentFilter;
        renderAnalyticsTable();
      });
    });
    $("analyticsSearchInput").addEventListener("input", (event) => {
      state.analyticsSearch = event.target.value;
      renderAnalyticsTable();
    });

    window.addEventListener("hashchange", () => {
      const hash = location.hash.replace("#", "");
      if (VIEW_META[hash] && state.data && state.view !== hash) switchView(hash, { scroll: false });
    });
  }

  function initialize() {
    $("quizOptions").innerHTML = renderQuizOptions();
    updateQuizOptionControls();
    bindEvents();
    const hash = location.hash.replace("#", "");
    if (VIEW_META[hash]) state.view = hash;
    updateViewChrome();
    loadState(true).then((ok) => {
      if (!ok) return;
      updateViewChrome();
      renderCurrentView();
      state.polling = window.setInterval(() => {
        if (!document.hidden && !state.spinning) loadState(false);
      }, 6000);
    });
  }

  initialize();
})();
