(() => {
  "use strict";

  const CODE = (new URLSearchParams(location.search).get("code") || "").trim().toUpperCase();
  const LOCAL_MODE = Boolean(window.CLASSFLOW_LOCAL_MODE);
  const CSRF_TOKEN = document.querySelector('meta[name="csrf-token"]')?.content || "";
  const API_BASE = `/api/classrooms/${encodeURIComponent(CODE)}`;
  const $ = (id) => document.getElementById(id);
  const qs = (selector, root = document) => root.querySelector(selector);
  const qsa = (selector, root = document) => Array.from(root.querySelectorAll(selector));

  const state = {
    data: null,
    selectedQuizId: null,
    selectedChoice: null,
    submitting: false,
    syncing: false,
    redirecting: false,
    polling: null,
    bannerTimer: null,
  };

  if (!CODE) {
    window.location.replace(LOCAL_MODE ? "join.html" : "/join");
    return;
  }

  function escapeHtml(value) {
    return String(value ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#039;");
  }

  function letterAt(index) {
    return String.fromCharCode(65 + index);
  }

  function clampPercent(value) {
    const number = Number(value);
    return Number.isFinite(number) ? Math.max(0, Math.min(100, number)) : 0;
  }

  function formatTime(iso) {
    if (!iso) return "—";
    const date = new Date(iso);
    if (Number.isNaN(date.getTime())) return "—";
    const day = `${date.getMonth() + 1}月${date.getDate()}日`;
    return `${day} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  }

  function showToast(message, type = "success") {
    const region = $("toastRegion");
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    region.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 230);
    }, 2800);
  }

  function flashBanner(message, type = "success") {
    const banner = $("studentBanner");
    banner.textContent = message;
    banner.className = `student-event-banner ${type}`;
    clearTimeout(state.bannerTimer);
    state.bannerTimer = setTimeout(() => banner.classList.add("hidden"), 5000);
  }

  function setSync(ok) {
    $("syncDot").classList.toggle("offline", !ok);
    $("syncText").textContent = ok ? "实时同步中" : "连接中断，正在重试…";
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
      if (response.status === 401 || response.status === 404) {
        state.redirecting = true;
        window.location.href = LOCAL_MODE
          ? `join.html?code=${encodeURIComponent(CODE)}`
          : `/join?code=${encodeURIComponent(CODE)}`;
        const error = new Error("redirect");
        error.isRedirect = true;
        throw error;
      }
      throw new Error(data.error || "请求失败，请稍后再试。");
    }
    return data;
  }

  async function loadState(initial = false) {
    if (state.syncing || state.redirecting) return;
    state.syncing = true;
    try {
      const data = await api("/student-state");
      state.data = data;
      setSync(true);
      $("studentLoading").classList.add("hidden");
      $("studentContent").classList.remove("hidden");
      renderStudent();
    } catch (error) {
      if (error.isRedirect) return;
      setSync(false);
      if (initial && !state.data) showLoadError(error.message);
    } finally {
      state.syncing = false;
    }
  }

  function showLoadError(message) {
    $("studentLoading").innerHTML = `
      <div class="student-load-error">
        <span>!</span>
        <h2>暂时进不去课堂</h2>
        <p>${escapeHtml(message)}</p>
        <button class="btn btn-dark" id="studentRetryBtn" type="button">再试一次</button>
      </div>`;
    $("studentRetryBtn")?.addEventListener("click", () => window.location.reload());
  }

  function renderStudent() {
    const data = state.data;
    if (!data) return;
    document.title = `${data.student.name} · ${data.classroom.name} · 课间`;
    $("headerClassName").textContent = data.classroom.name;
    $("headerClassCode").textContent = data.classroom.code;
    $("studentName").textContent = data.student.name;

    const attendanceRate = data.session_count ? Math.round((data.attendance_count / data.session_count) * 100) : null;
    $("studentAttendanceRate").textContent = attendanceRate === null ? "—" : `${attendanceRate}%`;
    $("studentAttendanceNote").textContent = data.session_count ? `${data.attendance_count}/${data.session_count} 次签到` : "还没有签到";
    $("studentCallCount").textContent = data.my_call_count;

    const attendance = data.attendance;
    const quiz = data.quiz;
    const hints = [];
    if (attendance?.is_open && !attendance.checked_in) hints.push("老师正在签到，记得确认到场");
    if (quiz?.status === "open" && !quiz.answered) hints.push("有一道随堂题等你作答");
    if (quiz?.status === "closed" && quiz.answered) hints.push("上一道题已经收卷");
    if (data.group) hints.push(`你在${data.group.name}`);
    $("studentSubline").textContent = hints.length ? `${hints[0]}。` : "准备参与今天的课堂互动。";

    renderCheckinCard();
    renderQuizCard();
    renderGroupCard();
    renderCallCard();
  }

  function emptyCard(kicker, title, text, kind = "") {
    return `
      <span class="panel-kicker">${kicker}</span>
      <div class="student-empty">
        <span class="student-empty-icon ${kind}" aria-hidden="true">✦</span>
        <div><h2>${escapeHtml(title)}</h2><p>${escapeHtml(text)}</p></div>
      </div>`;
  }

  function renderCheckinCard() {
    const data = state.data;
    const attendance = data.attendance;
    const container = $("studentCheckinCard");
    if (!attendance) {
      container.innerHTML = emptyCard("ATTENDANCE", "等待老师发起签到", "老师发起后，这里会出现一个醒目的“立即签到”按钮。", "lime");
      return;
    }
    const total = data.students_count || 1;
    const percent = clampPercent((attendance.present_count / total) * 100);
    let action = "";
    if (attendance.checked_in) {
      action = `
        <div class="student-checkin-success">
          <span class="success-check" aria-hidden="true">✓</span>
          <div><b>已签到</b><small>${formatTime(attendance.checked_in_at)} 完成确认</small></div>
        </div>`;
    } else if (attendance.is_open) {
      action = `<button class="student-primary-btn" type="button" data-checkin="${attendance.id}">立即签到 <span aria-hidden="true">→</span></button>`;
    } else {
      action = `<div class="student-muted-box">这次签到已经结束，你没有签到记录。</div>`;
    }
    container.innerHTML = `
      <div class="student-card-head">
        <div><span class="panel-kicker">ATTENDANCE</span><h2>${attendance.is_open ? "现在签到" : "最近一次签到"}</h2></div>
        <span class="student-pill ${attendance.is_open ? "live" : ""}">${attendance.is_open ? '<i class="live-dot"></i> 进行中' : "已结束"}</span>
      </div>
      <div class="student-checkin-main">
        <div class="student-checkin-copy">
          <h3>${escapeHtml(attendance.title)}</h3>
          <p>${attendance.is_open ? "确认你已经到场，让老师看到你。" : "这是最近一次签到，结果已经保存。"}</p>
        </div>
        <div class="student-checkin-code"><span>签到码</span><strong>${attendance.code}</strong></div>
      </div>
      <div class="student-checkin-progress">
        <div class="student-progress-track"><i style="width:${percent}%"></i></div>
        <div class="student-progress-caption"><span>已有 ${attendance.present_count}/${data.students_count} 人签到</span><b>${Math.round(percent)}%</b></div>
      </div>
      ${action}`;
  }

  function reviewOption(quiz, index) {
    const isCorrect = index === quiz.correct_index;
    const isMine = index === quiz.my_choice;
    const cls = [isCorrect ? "correct" : "", isMine ? "mine" : "", isMine && !isCorrect ? "wrong" : ""].join(" ");
    return `
      <div class="student-quiz-option review ${cls}">
        <span class="student-option-letter">${letterAt(index)}</span>
        <span class="student-option-text">${escapeHtml(quiz.options[index])}</span>
        <i>${isCorrect ? "正确答案" : isMine ? "你的选择" : ""}</i>
      </div>`;
  }

  function renderQuizCard() {
    const data = state.data;
    const quiz = data.quiz;
    const container = $("studentQuizCard");
    if (!quiz) {
      container.innerHTML = emptyCard("QUIZ", "等待老师出题", "随堂题发布后会自动出现在这里，不用刷新页面。", "orange");
      return;
    }
    if (state.selectedQuizId !== quiz.id) {
      state.selectedQuizId = quiz.id;
      state.selectedChoice = quiz.my_choice ?? null;
    }
    if (quiz.answered) state.selectedChoice = quiz.my_choice;

    if (quiz.status === "closed") {
      const feedback = quiz.answered
        ? quiz.is_correct
          ? `<div class="student-quiz-feedback correct"><span>✓</span><div><b>回答正确！</b><small>这题的正确答案是 ${letterAt(quiz.correct_index)}。</small></div></div>`
          : `<div class="student-quiz-feedback wrong"><span>×</span><div><b>再想一想</b><small>正确答案是 ${letterAt(quiz.correct_index)} · ${escapeHtml(quiz.options[quiz.correct_index])}</small></div></div>`
        : `<div class="student-muted-box">这一题已经收卷，你没有提交答案。正确答案是 ${letterAt(quiz.correct_index)}。</div>`;
      container.innerHTML = `
        <div class="student-card-head">
          <div><span class="panel-kicker">QUIZ REVIEW</span><h2>随堂题回顾</h2></div>
          <span class="student-pill">已收卷</span>
        </div>
        <h3 class="student-question-title">${escapeHtml(quiz.question)}</h3>
        <div class="student-quiz-options review-list">${quiz.options.map((_, index) => reviewOption(quiz, index)).join("")}</div>
        ${feedback}`;
      return;
    }

    const selected = state.selectedChoice;
    const answered = quiz.answered;
    const locked = answered || state.submitting;
    const options = quiz.options.map((option, index) => `
      <button class="student-quiz-option ${selected === index ? "selected" : ""} ${answered ? "submitted locked" : ""}"
              type="button" data-quiz-choice="${index}" aria-pressed="${selected === index}" ${locked ? "disabled" : ""}>
        <span class="student-option-letter">${letterAt(index)}</span>
        <span class="student-option-text">${escapeHtml(option)}</span>
        <i>${answered && quiz.my_choice === index ? "✓ 已选" : ""}</i>
      </button>`).join("");
    const action = answered
      ? `<div class="student-answer-wait"><span class="success-check" aria-hidden="true">✓</span><div><b>答案已提交</b><small>等待老师收卷，收卷后会显示正确答案。</small></div></div>`
      : `<button class="student-primary-btn" id="studentQuizSubmit" type="button" ${selected === null || state.submitting ? "disabled" : ""}>
          ${state.submitting ? '<span class="spinner"></span> 正在提交…' : "提交答案"} <span aria-hidden="true">→</span>
        </button>`;
    container.innerHTML = `
      <div class="student-card-head">
        <div><span class="panel-kicker">LIVE QUIZ</span><h2>随堂测进行中</h2></div>
        <span class="student-pill live"><i class="live-dot"></i> 作答中</span>
      </div>
      <h3 class="student-question-title">${escapeHtml(quiz.question)}</h3>
      <div class="student-quiz-options">${options}</div>
      <div class="student-quiz-foot"><span>已有 ${quiz.answered_count}/${quiz.total_students} 人提交</span><span>${selected !== null && !answered ? "已选择，记得提交" : ""}</span></div>
      ${action}`;
  }

  function renderGroupCard() {
    const data = state.data;
    const group = data.group;
    const container = $("studentGroupCard");
    if (!group) {
      container.innerHTML = emptyCard("YOUR GROUP", "还没有分组", "老师生成分组后，你的组名和小组成员会出现在这里。", "blue");
      return;
    }
    container.innerHTML = `
      <div class="student-card-head">
        <div><span class="panel-kicker">YOUR GROUP</span><h2>我的小组</h2></div>
        <span class="student-pill">${group.members.length} 人</span>
      </div>
      <div class="student-group-title">${escapeHtml(group.name)}</div>
      <p class="student-group-desc">找到小伙伴，一起完成这堂课的探索。</p>
      <div class="student-member-list">
        ${group.members.map((member) => `
          <div class="student-member ${member.id === data.student.id ? "is-me" : ""}">
            <span class="student-avatar" aria-hidden="true">${escapeHtml(member.name.slice(0, 1))}</span>
            <span>${escapeHtml(member.name)}</span>
            ${member.id === data.student.id ? "<i>我</i>" : ""}
          </div>`).join("")}
      </div>`;
  }

  function renderCallCard() {
    const data = state.data;
    const call = data.last_call;
    const container = $("studentCallCard");
    if (!call) {
      container.innerHTML = emptyCard("RANDOM CALL", "还没有点名", "老师开始随机点名后，这里会显示被点到的同学。", "yellow");
      return;
    }
    container.classList.toggle("is-me", call.is_me);
    container.innerHTML = `
      <div class="student-card-head">
        <div><span class="panel-kicker">RANDOM CALL</span><h2>${call.is_me ? "刚才点到你啦！" : "最近一次点名"}</h2></div>
        <span class="student-pill ${call.is_me ? "orange" : ""}">${call.is_me ? "就是你" : "随机点名"}</span>
      </div>
      <div class="student-called-name">${escapeHtml(call.student_name)}</div>
      <p class="student-called-meta">${formatTime(call.called_at)} · 课堂随机点名</p>
      <div class="student-call-note">${call.is_me ? "放松一点，准备好分享你的想法就好。" : "下一次也许就是你，保持在线，随时准备回答。"}</div>`;
  }

  async function checkIn(sessionId, button) {
    if (state.submitting) return;
    state.submitting = true;
    if (button) {
      button.disabled = true;
      button.innerHTML = '<span class="spinner"></span> 正在确认签到…';
    }
    try {
      const data = await api("/attendance/checkin", { method: "POST", body: { session_id: sessionId } });
      state.data = data;
      renderStudent();
      flashBanner("签到成功，已确认到场。", "success");
      setSync(true);
    } catch (error) {
      if (error.isRedirect) return;
      state.submitting = false;
      renderCheckinCard();
      showToast(error.message, "error");
    } finally {
      state.submitting = false;
    }
  }

  async function submitAnswer() {
    const data = state.data;
    const quiz = data?.quiz;
    if (!quiz || quiz.status !== "open" || quiz.answered || state.selectedChoice === null || state.submitting) return;
    const choiceIndex = state.selectedChoice;
    state.submitting = true;
    renderQuizCard();
    try {
      const response = await api(`/quizzes/${quiz.id}/answer`, { method: "POST", body: { choice_index: choiceIndex } });
      state.data = response;
      state.submitting = false;
      renderStudent();
      flashBanner("答案已提交，等待老师收卷。", "success");
      setSync(true);
    } catch (error) {
      if (error.isRedirect) return;
      state.submitting = false;
      renderQuizCard();
      showToast(error.message, "error");
      if (error.message.includes("已经提交")) loadState(false);
    } finally {
      state.submitting = false;
    }
  }

  function bindEvents() {
    $("studentQuizCard").addEventListener("click", (event) => {
      const option = event.target.closest("[data-quiz-choice]");
      if (option) {
        const quiz = state.data?.quiz;
        if (!quiz || quiz.status !== "open" || quiz.answered || state.submitting) return;
        state.selectedChoice = Number(option.dataset.quizChoice);
        renderQuizCard();
        return;
      }
      if (event.target.closest("#studentQuizSubmit")) submitAnswer();
    });

    $("studentCheckinCard").addEventListener("click", (event) => {
      const button = event.target.closest("[data-checkin]");
      if (button) checkIn(Number(button.dataset.checkin), button);
    });

    $("studentRefreshBtn").addEventListener("click", async () => {
      $("studentRefreshBtn").classList.add("is-spinning");
      await loadState(false);
      $("studentRefreshBtn").classList.remove("is-spinning");
      showToast(state.data ? "课堂信息已刷新" : "刷新失败，请稍后再试", state.data ? "success" : "error");
    });

    document.addEventListener("visibilitychange", () => {
      if (!document.hidden) loadState(false);
    });
    window.addEventListener("online", () => loadState(false));
  }

  function initialize() {
    bindEvents();
    state.polling = setInterval(() => {
      if (!document.hidden && !state.submitting) loadState(false);
    }, 3500);
    loadState(true);
  }

  initialize();
})();
