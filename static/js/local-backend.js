/*
 * Client-side API simulator for the GitHub Pages showcase.
 * It mirrors the Flask endpoints closely enough that the same UI works in a
 * browser without a server. Data is stored in localStorage and is therefore
 * local to this browser. The Flask application remains the multi-device edition.
 */
(() => {
  "use strict";

  window.CLASSFLOW_LOCAL_MODE = true;

  const STORAGE_KEY = "classflow_local_demo_v1";
  const DEMO_CODE = "DEMO26";
  const GROUP_NAMES = ["追光组", "星火组", "拾光组", "知行组", "远航组", "青禾组", "破浪组", "云帆组", "向阳组", "逐梦组", "启明组", "思辨组"];
  const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
  const nativeFetch = window.fetch.bind(window);

  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function nowIso() { return new Date().toISOString().replace(/\.\d{3}Z$/, "Z"); }
  function round1(value) { return Math.round(Number(value) * 10) / 10; }
  function clamp(value) { return Math.max(0, Math.min(100, Number(value) || 0)); }
  function idOf(items) { return (items || []).reduce((max, item) => Math.max(max, Number(item.id) || 0), 0) + 1; }
  function randomCode() {
    let output = "";
    for (let index = 0; index < 6; index += 1) output += ALPHABET[Math.floor(Math.random() * ALPHABET.length)];
    return output;
  }
  function shuffle(items) {
    const copy = items.slice();
    for (let index = copy.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(Math.random() * (index + 1));
      [copy[index], copy[swap]] = [copy[swap], copy[index]];
    }
    return copy;
  }
  function parseNames(raw) {
    let pieces = [];
    if (Array.isArray(raw)) pieces = raw;
    else if (typeof raw === "string") pieces = raw.split(/[\n\r,，、;；]+/);
    const seen = new Set();
    const names = [];
    for (const piece of pieces) {
      const name = String(piece || "").replace(/\s+/g, " ").trim().slice(0, 24);
      if (name && !/[<>\x00-\x1f\x7f]/.test(name) && !seen.has(name)) { seen.add(name); names.push(name); }
    }
    return names;
  }
  function isStrongPassword(value) {
    return value.length >= 8 && value.length <= 64 && /[A-Za-z]/.test(value) && /\d/.test(value) && !/\s/.test(value);
  }
  function clean(value, max) { return String(value ?? "").replace(/\s+/g, " ").trim().slice(0, max || 100); }

  function newStore() {
    return { classes: {}, pins: {}, studentByClass: {}, nextClassId: 1 };
  }

  function loadStore() {
    let store = null;
    try { store = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null"); } catch (error) { store = null; }
    if (!store || typeof store !== "object") store = newStore();
    if (!store.classes) store.classes = {};
    if (!store.pins) store.pins = {};
    if (!store.studentByClass) store.studentByClass = {};
    if (!store.nextClassId) store.nextClassId = 1;
    if (!store.classes[DEMO_CODE] && window.CLASSFLOW_LOCAL_SEED) {
      store.classes[DEMO_CODE] = clone(window.CLASSFLOW_LOCAL_SEED);
      store.pins[DEMO_CODE] = "2468";
      saveStore(store);
    }
    return store;
  }

  function saveStore(store) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(store));
      const channel = new BroadcastChannel("classflow_local_demo");
      channel.postMessage({ type: "changed", at: Date.now() });
      channel.close();
    } catch (error) { /* storage can be unavailable in private browsers */ }
  }

  function normalizeClass(raw) {
    const data = clone(raw);
    data.students = data.students || [];
    data.attendance_sessions = data.attendance_sessions || [];
    data.quizzes = data.quizzes || [];
    data.calls = data.calls || [];
    const nameById = new Map(data.students.map((student) => [student.id, student.name]));

    data.attendance_sessions.forEach((attendance) => {
      attendance.is_open = Boolean(attendance.is_open);
      attendance.records = attendance.records || [];
      attendance.records.forEach((record) => { if (!record.student_name) record.student_name = nameById.get(record.student_id) || ""; });
      attendance.present_count = attendance.records.length;
    });
    data.quizzes.forEach((quiz) => {
      quiz.answers = quiz.answers || [];
      quiz.answers.forEach((answer) => { if (!answer.student_name) answer.student_name = nameById.get(answer.student_id) || ""; });
      const distribution = quiz.options.map(() => 0);
      quiz.answers.forEach((answer) => { if (answer.choice_index >= 0 && answer.choice_index < distribution.length) distribution[answer.choice_index] += 1; });
      const correct = quiz.answers.filter((answer) => answer.choice_index === quiz.correct_index).length;
      quiz.stats = {
        answered: quiz.answers.length,
        correct,
        accuracy: quiz.answers.length ? round1((100 * correct) / quiz.answers.length) : 0,
        distribution,
      };
    });
    data.calls.forEach((call) => { if (!call.student_name) call.student_name = nameById.get(call.student_id) || ""; });

    if (data.group_set) {
      data.group_set.groups.forEach((group) => {
        group.members = (group.members || []).map((member) => ({ id: member.id, name: member.name || nameById.get(member.id) || "" }));
      });
    }
    data.classroom.is_demo = data.classroom.code === DEMO_CODE;
    data.analytics = calculateAnalytics(data);
    data.server_time = nowIso();
    return data;
  }

  function calculateAnalytics(data) {
    const students = data.students;
    const sessions = data.attendance_sessions;
    const quizzes = data.quizzes;
    const studentCount = students.length;
    const sessionCount = sessions.length;
    const quizCount = quizzes.length;

    const callMap = new Map();
    for (const call of data.calls) {
      const entry = callMap.get(call.student_id) || { count: 0, last_called_at: null };
      entry.count += 1;
      if (!entry.last_called_at || new Date(call.called_at) > new Date(entry.last_called_at)) entry.last_called_at = call.called_at;
      callMap.set(call.student_id, entry);
    }

    const attendanceMap = new Map();
    let totalPresent = 0;
    for (const attendance of sessions) {
      const presentIds = new Set(attendance.records.map((record) => record.student_id));
      totalPresent += presentIds.size;
      for (const studentId of presentIds) attendanceMap.set(studentId, (attendanceMap.get(studentId) || 0) + 1);
    }

    const answerMap = new Map();
    let totalAnswers = 0;
    let totalCorrect = 0;
    for (const quiz of quizzes) {
      for (const answer of quiz.answers) {
        const correct = answer.choice_index === quiz.correct_index;
        const entry = answerMap.get(answer.student_id) || { count: 0, correct: 0 };
        entry.count += 1;
        if (correct) entry.correct += 1;
        answerMap.set(answer.student_id, entry);
        totalAnswers += 1;
        if (correct) totalCorrect += 1;
      }
    }

    const studentStats = students.map((student) => {
      const attendanceCount = attendanceMap.get(student.id) || 0;
      const answers = answerMap.get(student.id) || { count: 0, correct: 0 };
      const attendanceRate = sessionCount ? round1((100 * attendanceCount) / sessionCount) : 0;
      const quizParticipation = quizCount ? round1((100 * answers.count) / quizCount) : 0;
      const accuracy = answers.count ? round1((100 * answers.correct) / answers.count) : 0;
      const engagement = round1(attendanceRate * 0.4 + quizParticipation * 0.3 + accuracy * 0.3);
      const status = engagement >= 80 ? "excellent" : engagement >= 60 ? "steady" : "attention";
      const callInfo = callMap.get(student.id) || {};
      return {
        student_id: student.id,
        name: student.name,
        attendance_count: attendanceCount,
        attendance_rate: attendanceRate,
        answered_count: answers.count,
        quiz_participation: quizParticipation,
        correct_count: answers.correct,
        accuracy,
        call_count: callInfo.count || 0,
        last_called_at: callInfo.last_called_at || null,
        engagement,
        status,
      };
    });

    const attendanceTrend = sessions.slice().reverse().map((attendance) => ({
      id: attendance.id,
      title: attendance.title,
      created_at: attendance.created_at,
      present: attendance.records.length,
      total: studentCount,
      rate: studentCount ? round1((100 * attendance.records.length) / studentCount) : 0,
    }));
    const quizTrend = quizzes.slice().reverse().map((quiz) => ({
      id: quiz.id,
      question: quiz.question,
      created_at: quiz.created_at,
      answered: quiz.stats.answered,
      total: studentCount,
      participation: studentCount ? round1((100 * quiz.stats.answered) / studentCount) : 0,
      accuracy: quiz.stats.accuracy,
    }));
    const attendanceRate = studentCount && sessionCount ? round1((100 * totalPresent) / (studentCount * sessionCount)) : 0;
    const quizParticipation = studentCount && quizCount ? round1((100 * totalAnswers) / (studentCount * quizCount)) : 0;
    const quizAccuracy = totalAnswers ? round1((100 * totalCorrect) / totalAnswers) : 0;
    const attentionCount = studentStats.filter((item) => item.status === "attention").length;
    const averageEngagement = studentCount ? round1(studentStats.reduce((sum, item) => sum + item.engagement, 0) / studentCount) : 0;
    let latestAttendance = null;
    if (sessions.length) {
      const latest = sessions[0];
      latestAttendance = {
        session_id: latest.id, title: latest.title, present: latest.records.length, total: studentCount,
        rate: studentCount ? round1((100 * latest.records.length) / studentCount) : 0, is_open: latest.is_open,
      };
    }
    const topStudents = studentStats.slice().sort((a, b) => b.engagement - a.engagement).slice(0, 3);
    const sortedStats = studentStats.slice().sort((a, b) => a.engagement - b.engagement);
    return {
      student_count: studentCount, session_count: sessionCount, quiz_count: quizCount,
      attendance_rate: attendanceRate, quiz_participation: quizParticipation, quiz_accuracy: quizAccuracy,
      total_answers: totalAnswers, total_correct: totalCorrect, average_engagement: averageEngagement,
      attention_count: attentionCount, latest_attendance: latestAttendance,
      attendance_trend: attendanceTrend, quiz_trend: quizTrend, students: sortedStats, top_students: topStudents,
    };
  }

  function studentState(rawClass, studentId) {
    const data = normalizeClass(rawClass);
    const student = data.students.find((item) => item.id === studentId);
    if (!student) return null;
    const studentsCount = data.students.length;
    const attendanceRow = data.attendance_sessions.slice().sort((a, b) => (Number(b.is_open) - Number(a.is_open)) || (new Date(b.created_at) - new Date(a.created_at)) || (b.id - a.id))[0] || null;
    let attendance = null;
    if (attendanceRow) {
      const record = attendanceRow.records.find((item) => item.student_id === studentId) || null;
      attendance = {
        id: attendanceRow.id, title: attendanceRow.title, code: attendanceRow.code, is_open: attendanceRow.is_open,
        created_at: attendanceRow.created_at, closed_at: attendanceRow.closed_at,
        checked_in: Boolean(record), checked_in_at: record ? record.checked_in_at : null,
        present_count: attendanceRow.records.length, total_students: studentsCount,
      };
    }
    const quizRow = data.quizzes.slice().sort((a, b) => (Number(b.status === "open") - Number(a.status === "open")) || (new Date(b.created_at) - new Date(a.created_at)) || (b.id - a.id))[0] || null;
    let quiz = null;
    if (quizRow) {
      const answer = quizRow.answers.find((item) => item.student_id === studentId) || null;
      quiz = {
        id: quizRow.id, question: quizRow.question, options: quizRow.options, status: quizRow.status,
        created_at: quizRow.created_at, closed_at: quizRow.closed_at,
        answered: Boolean(answer), my_choice: answer ? answer.choice_index : null,
        answered_at: answer ? answer.answered_at : null, answered_count: quizRow.answers.length, total_students: studentsCount,
      };
      if (quizRow.status === "closed") {
        quiz.correct_index = quizRow.correct_index;
        if (answer) quiz.is_correct = answer.choice_index === quizRow.correct_index;
      }
    }
    let group = null;
    if (data.group_set) {
      const membership = data.group_set.groups.find((item) => item.members.some((member) => member.id === studentId));
      if (membership) group = { id: membership.id, name: membership.name, position: membership.position, created_at: data.group_set.created_at, members: membership.members };
    }
    const sortedCalls = data.calls.slice().sort((a, b) => (new Date(b.called_at) - new Date(a.called_at)) || (b.id - a.id));
    const lastCallRow = sortedCalls[0] || null;
    const lastCall = lastCallRow ? { student_id: lastCallRow.student_id, student_name: lastCallRow.student_name, called_at: lastCallRow.called_at, is_me: lastCallRow.student_id === studentId } : null;
    return {
      classroom: { code: data.classroom.code, name: data.classroom.name, teacher_name: data.classroom.teacher_name },
      student: { id: student.id, name: student.name }, students_count: studentsCount,
      attendance, quiz, group, last_call: lastCall,
      my_call_count: data.calls.filter((call) => call.student_id === studentId).length,
      attendance_count: data.attendance_sessions.filter((item) => item.records.some((record) => record.student_id === studentId)).length,
      session_count: data.attendance_sessions.length,
      server_time: nowIso(),
    };
  }

  function jsonResponse(payload, status = 200) {
    return new Response(JSON.stringify(payload), { status, headers: { "Content-Type": "application/json; charset=utf-8" } });
  }
  function ok(payload, status = 200) { return jsonResponse(Object.assign({ success: true }, payload), status); }
  function fail(message, status = 400) { return jsonResponse({ success: false, error: message }, status); }

  async function readBody(init) {
    if (!init || !init.body) return {};
    if (typeof init.body === "string") { try { return JSON.parse(init.body); } catch (error) { return {}; } }
    return {};
  }

  async function handleApi(url, init) {
    const method = (init?.method || "GET").toUpperCase();
    const path = url.pathname;
    const store = loadStore();
    if (method === "GET" && path === "/api/health") return ok({ service: "classflow-static" });
    if (method === "POST" && path === "/api/classrooms") return createClass(store, await readBody(init));
    if (method === "POST" && path === "/api/teacher/login") return login(store, await readBody(init));
    if (method === "POST" && path === "/api/teacher/logout") return ok({});
    if (method === "POST" && path === "/api/demo/reset") return resetDemo(store);

    const match = path.match(/^\/api\/classrooms\/([^/]+)(\/.*)?$/);
    if (!match) return fail("接口不存在。", 404);
    const code = decodeURIComponent(match[1]).toUpperCase();
    const rest = match[2] || "";
    const rawClass = store.classes[code];
    if (!rawClass) return fail("没有找到这个课堂，请检查课堂码。", 404);
    const body = await readBody(init);
    const studentId = store.studentByClass[code];

    if (method === "GET" && rest === "/teacher-state") return ok(normalizeClass(rawClass));
    if (method === "GET" && rest === "/student-state") {
      if (!studentId) return fail("请先输入姓名加入课堂。", 401);
      const result = studentState(rawClass, studentId);
      return result ? ok(result) : fail("请先输入姓名加入课堂。", 401);
    }
    if (method === "POST" && rest === "/join") return joinClass(store, code, body);
    if (method === "POST" && rest === "/students") return addStudents(store, code, body);
    if (method === "POST" && rest === "/attendance/start") return startAttendance(store, code, body);
    if (method === "POST" && rest === "/attendance/checkin") return checkIn(store, code, body);
    if (method === "POST" && rest === "/groups") return createGroups(store, code, body);
    if (method === "POST" && rest === "/quizzes") return createQuiz(store, code, body);
    if (method === "POST" && rest === "/call") return randomCall(store, code, body);
    if (method === "POST" && rest === "/quizzes/close" && body.quizId) return closeQuiz(store, code, body.quizId);

    let piece = rest.match(/^\/attendance\/(\d+)\/close$/);
    if (method === "POST" && piece) return closeAttendance(store, code, Number(piece[1]));
    piece = rest.match(/^\/attendance\/(\d+)\/students\/(\d+)$/);
    if (method === "POST" && piece) return toggleAttendance(store, code, Number(piece[1]), Number(piece[2]), body);
    piece = rest.match(/^\/quizzes\/(\d+)\/close$/);
    if (method === "POST" && piece) return closeQuiz(store, code, Number(piece[1]));
    piece = rest.match(/^\/quizzes\/(\d+)\/answer$/);
    if (method === "POST" && piece) return answerQuiz(store, code, Number(piece[1]), body);

    return fail("接口不存在。", 404);
  }

  function createClass(store, body) {
    const name = clean(body.name, 40);
    const teacherName = clean(body.teacher_name, 20);
    const pin = String(body.pin ?? "").trim();
    if (!name) return fail("请填写课堂名称。");
    if (!teacherName) return fail("请填写教师称呼。");
    if (!isStrongPassword(pin)) return fail("管理密码至少 8 位，且需同时包含字母和数字。");
    const names = parseNames(body.students || "");
    if (names.length > 300) return fail("一次最多导入 300 名学生。");
    let code = randomCode();
    while (store.classes[code]) code = randomCode();
    const createdAt = nowIso();
    const data = {
      classroom: { id: store.nextClassId, code, name, teacher_name: teacherName, created_at: createdAt, is_demo: false },
      students: names.map((studentName, index) => ({ id: index + 1, name: studentName, joined_at: createdAt })),
      attendance_sessions: [], group_set: null, quizzes: [], calls: [],
    };
    store.nextClassId += 1;
    store.classes[code] = data;
    store.pins[code] = pin;
    saveStore(store);
    return ok({ code, teacher_url: `teacher.html?code=${code}`, classroom_name: name, students_added: names.length }, 201);
  }

  function login(store, body) {
    const code = clean(body.code, 12).toUpperCase();
    const pin = String(body.pin ?? "").trim();
    if (!store.classes[code] || store.pins[code] !== pin) return fail("课堂码或管理密码不正确。", 401);
    return ok({ code, teacher_url: `teacher.html?code=${code}` });
  }

  function resetDemo(store) {
    if (!window.CLASSFLOW_LOCAL_SEED) return fail("演示数据不可用。", 500);
    store.classes[DEMO_CODE] = clone(window.CLASSFLOW_LOCAL_SEED);
    store.pins[DEMO_CODE] = "2468";
    saveStore(store);
    return ok({ code: DEMO_CODE });
  }

  function joinClass(store, code, body) {
    const name = clean(body.name, 24);
    if (!name) return fail("请输入你的姓名。");
    if (/[<>]/.test(name)) return fail("姓名不能包含 < 或 > 等 HTML 字符。");
    const data = store.classes[code];
    let student = data.students.find((item) => item.name === name);
    if (!student) {
      if (name.length < 2) return fail("姓名至少需要 2 个字符。");
      student = { id: idOf(data.students), name, joined_at: nowIso() };
      data.students.push(student);
    }
    store.studentByClass[code] = student.id;
    saveStore(store);
    return ok({ code, student: { id: student.id, name: student.name }, student_url: `student.html?code=${code}` });
  }

  function addStudents(store, code, body) {
    const names = parseNames(body.students || "");
    if (!names.length) return fail("请粘贴或输入至少一名学生。");
    if (names.length > 300) return fail("一次最多导入 300 名学生。");
    const data = store.classes[code];
    const existing = new Set(data.students.map((item) => item.name));
    let added = 0;
    const skipped = [];
    for (const name of names) {
      if (existing.has(name)) { skipped.push(name); continue; }
      data.students.push({ id: idOf(data.students), name, joined_at: nowIso() });
      existing.add(name);
      added += 1;
    }
    saveStore(store);
    return ok({ added, skipped, state: normalizeClass(data) });
  }

  function startAttendance(store, code, body) {
    const data = store.classes[code];
    const title = clean(body.title || "随堂签到", 50) || "随堂签到";
    const at = nowIso();
    data.attendance_sessions.forEach((item) => { if (item.is_open) { item.is_open = false; item.closed_at = at; } });
    const attendance = { id: idOf(data.attendance_sessions), title, code: String(Math.floor(1000 + Math.random() * 9000)), is_open: true, created_at: at, closed_at: null, records: [], present_count: 0 };
    data.attendance_sessions.unshift(attendance);
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function closeAttendance(store, code, sessionId) {
    const data = store.classes[code];
    const attendance = data.attendance_sessions.find((item) => item.id === sessionId);
    if (!attendance) return fail("签到场次不存在。", 404);
    if (attendance.is_open) { attendance.is_open = false; attendance.closed_at = nowIso(); }
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function toggleAttendance(store, code, sessionId, studentId, body) {
    const data = store.classes[code];
    const attendance = data.attendance_sessions.find((item) => item.id === sessionId);
    const student = data.students.find((item) => item.id === studentId);
    if (!attendance || !student) return fail("签到场次或学生不存在。", 404);
    attendance.records = attendance.records || [];
    if (body.present) {
      if (!attendance.records.some((item) => item.student_id === studentId)) attendance.records.push({ student_id: studentId, student_name: student.name, checked_in_at: nowIso() });
    } else attendance.records = attendance.records.filter((item) => item.student_id !== studentId);
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function checkIn(store, code, body) {
    const studentId = store.studentByClass[code];
    if (!studentId) return fail("请先输入姓名加入课堂。", 401);
    const data = store.classes[code];
    const attendance = data.attendance_sessions.find((item) => item.id === Number(body.session_id));
    if (!attendance) return fail("签到场次不存在。", 404);
    if (!attendance.is_open) return fail("这次签到已经结束啦。", 409);
    const student = data.students.find((item) => item.id === studentId);
    if (!student) return fail("请先输入姓名加入课堂。", 401);
    attendance.records = attendance.records || [];
    if (!attendance.records.some((item) => item.student_id === studentId)) attendance.records.push({ student_id: studentId, student_name: student.name, checked_in_at: nowIso() });
    saveStore(store);
    return ok(studentState(data, studentId));
  }

  function createGroups(store, code, body) {
    const data = store.classes[code];
    const size = Number.parseInt(body.size, 10);
    if (!Number.isInteger(size) || size < 2 || size > 8) return fail("每组人数需在 2–8 人之间。");
    const source = body.source === "present" ? "present" : "all";
    let eligible;
    if (source === "present") {
      const latest = data.attendance_sessions.slice().sort((a, b) => (Number(b.is_open) - Number(a.is_open)) || (new Date(b.created_at) - new Date(a.created_at)) || (b.id - a.id))[0];
      if (!latest) return fail("还没有签到记录，请先发起签到或选择“全班同学”。");
      const ids = new Set(latest.records.map((item) => item.student_id));
      eligible = data.students.filter((item) => ids.has(item.id));
    } else eligible = data.students.slice();
    if (eligible.length < 2) return fail("至少需要 2 名同学才能分组。");
    const groupCount = Math.max(1, Math.ceil(eligible.length / size));
    const shuffled = shuffle(eligible);
    const base = Math.floor(shuffled.length / groupCount);
    const remainder = shuffled.length % groupCount;
    const groups = [];
    const setAt = nowIso();
    let cursor = 0;
    for (let index = 0; index < groupCount; index += 1) {
      const count = base + (index < remainder ? 1 : 0);
      groups.push({
        id: index + 1,
        name: GROUP_NAMES[index] || `第 ${index + 1} 组`,
        position: index + 1,
        members: shuffled.slice(cursor, cursor + count).map((item) => ({ id: item.id, name: item.name })),
      });
      cursor += count;
    }
    data.group_set = { id: (data.group_set?.id || 0) + 1, source, created_at: setAt, groups };
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function createQuiz(store, code, body) {
    const data = store.classes[code];
    const question = clean(body.question, 300);
    if (question.length < 2) return fail("请填写题目内容。");
    if (!Array.isArray(body.options) || body.options.length < 2 || body.options.length > 4) return fail("请提供 2–4 个选项。");
    const options = body.options.map((option) => clean(option, 120));
    if (options.some((option) => !option)) return fail("选项内容不能为空。");
    if (new Set(options).size !== options.length) return fail("选项内容不能重复。");
    const correctIndex = Number(body.correct_index);
    if (!Number.isInteger(correctIndex) || correctIndex < 0 || correctIndex >= options.length) return fail("正确答案无效。");
    const at = nowIso();
    data.quizzes.forEach((quiz) => { if (quiz.status === "open") { quiz.status = "closed"; quiz.closed_at = at; } });
    const quiz = { id: idOf(data.quizzes), question, options, correct_index: correctIndex, status: "open", created_at: at, closed_at: null, answers: [], stats: { answered: 0, correct: 0, accuracy: 0, distribution: options.map(() => 0) } };
    data.quizzes.unshift(quiz);
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function closeQuiz(store, code, quizId) {
    const data = store.classes[code];
    const quiz = data.quizzes.find((item) => item.id === Number(quizId));
    if (!quiz) return fail("题目不存在。", 404);
    if (quiz.status === "open") { quiz.status = "closed"; quiz.closed_at = nowIso(); }
    saveStore(store);
    return ok({ state: normalizeClass(data) });
  }

  function answerQuiz(store, code, quizId, body) {
    const studentId = store.studentByClass[code];
    if (!studentId) return fail("请先输入姓名加入课堂。", 401);
    const data = store.classes[code];
    const quiz = data.quizzes.find((item) => item.id === Number(quizId));
    if (!quiz) return fail("题目不存在。", 404);
    if (quiz.status !== "open") return fail("这道题已经收卷，不能再提交。", 409);
    const choice = Number(body.choice_index);
    if (!Number.isInteger(choice) || choice < 0 || choice >= quiz.options.length) return fail("选项无效。");
    if (quiz.answers.some((item) => item.student_id === studentId)) return fail("你已经提交过答案啦。", 409);
    const student = data.students.find((item) => item.id === studentId);
    if (!student) return fail("请先输入姓名加入课堂。", 401);
    quiz.answers.push({ student_id: studentId, student_name: student.name, choice_index: choice, answered_at: nowIso() });
    saveStore(store);
    return ok(studentState(data, studentId));
  }

  function randomCall(store, code, body) {
    const data = store.classes[code];
    const scope = body.scope === "present" ? "present" : "all";
    const fair = body.fair !== false;
    if (!data.students.length) return fail("名单还是空的，请先导入学生。");
    let eligible = data.students.slice();
    if (scope === "present") {
      const latest = data.attendance_sessions.slice().sort((a, b) => (Number(b.is_open) - Number(a.is_open)) || (new Date(b.created_at) - new Date(a.created_at)) || (b.id - a.id))[0];
      if (!latest) return fail("还没有签到记录，请选择“全班同学”。");
      const ids = new Set(latest.records.map((item) => item.student_id));
      eligible = eligible.filter((student) => ids.has(student.id));
    }
    if (!eligible.length) return fail("当前范围内没有可点名的同学。");
    const basePool = eligible.length;
    if (fair) {
      const counts = new Map();
      for (const call of data.calls) counts.set(call.student_id, (counts.get(call.student_id) || 0) + 1);
      const lowest = Math.min(...eligible.map((student) => counts.get(student.id) || 0));
      eligible = eligible.filter((student) => (counts.get(student.id) || 0) === lowest);
    }
    const chosen = eligible[Math.floor(Math.random() * eligible.length)];
    data.calls.unshift({ id: idOf(data.calls), student_id: chosen.id, student_name: chosen.name, called_at: nowIso() });
    saveStore(store);
    return ok({ called: { student_id: chosen.id, student_name: chosen.name }, scope: scope === "present" ? "已签到同学" : "全班同学", fair, base_pool_size: basePool, pool_size: eligible.length, state: normalizeClass(data) });
  }

  window.fetch = async function localFetch(input, init) {
    const requestUrl = typeof input === "string" ? input : input?.url;
    if (requestUrl) {
      try {
        const url = new URL(requestUrl, window.location.href);
        if (url.pathname.startsWith("/api/")) return handleApi(url, init);
      } catch (error) { /* fall through to native fetch */ }
    }
    return nativeFetch(input, init);
  };

  function addDemoNote() {
    if (document.querySelector(".local-demo-note")) return;
    const note = document.createElement("div");
    note.className = "local-demo-note";
    note.innerHTML = "<b>在线演示</b> 数据保存在当前浏览器 · 多设备互动请使用完整服务";
    document.body.appendChild(note);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", addDemoNote);
  else addDemoNote();
})();
