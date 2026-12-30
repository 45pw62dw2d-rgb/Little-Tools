(() => {
  "use strict";

  const dialog = document.getElementById("createDialog");
  const form = document.getElementById("createClassForm");
  const errorBox = document.getElementById("createError");
  const submitBtn = document.getElementById("createSubmitBtn");
  const toastRegion = document.getElementById("toastRegion");
  const CSRF_TOKEN = document.querySelector('meta[name="csrf-token"]')?.content || "";

  const showToast = (message, type = "success") => {
    if (!toastRegion) return;
    const toast = document.createElement("div");
    toast.className = `toast ${type}`;
    toast.textContent = message;
    toastRegion.appendChild(toast);
    setTimeout(() => {
      toast.classList.add("leaving");
      setTimeout(() => toast.remove(), 230);
    }, 2600);
  };

  const openCreate = (event) => {
    if (event) event.preventDefault();
    if (!dialog.open) dialog.showModal();
    document.body.classList.add("no-scroll");
    setTimeout(() => document.getElementById("className")?.focus(), 80);
  };

  const closeCreate = () => {
    if (dialog.open) dialog.close();
    document.body.classList.remove("no-scroll");
  };

  document.querySelectorAll("#navCreateBtn, #heroCreateBtn, #flowCreateBtn, #closingCreateBtn").forEach((button) => {
    button.addEventListener("click", openCreate);
  });

  dialog.querySelectorAll("[data-close-dialog]").forEach((button) => {
    button.addEventListener("click", closeCreate);
  });

  dialog.addEventListener("close", () => document.body.classList.remove("no-scroll"));

  dialog.addEventListener("click", (event) => {
    const rect = dialog.getBoundingClientRect();
    const inside = event.clientX >= rect.left && event.clientX <= rect.right &&
      event.clientY >= rect.top && event.clientY <= rect.bottom;
    if (!inside) closeCreate();
  });

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.classList.add("hidden");
    errorBox.textContent = "";

    const name = document.getElementById("className").value.trim();
    const teacherName = document.getElementById("teacherName").value.trim();
    const pin = document.getElementById("classPin").value.trim();
    const students = document.getElementById("classRoster").value;

    if (!name) {
      errorBox.textContent = "先给课堂起一个名字吧。";
      errorBox.classList.remove("hidden");
      document.getElementById("className").focus();
      return;
    }
    if (!teacherName) {
      errorBox.textContent = "请填写你的教师称呼。";
      errorBox.classList.remove("hidden");
      document.getElementById("teacherName").focus();
      return;
    }
    if (pin.length < 8 || pin.length > 64 || !/[A-Za-z]/.test(pin) || !/\d/.test(pin) || /\s/.test(pin)) {
      errorBox.textContent = "管理密码至少 8 位，且需同时包含字母和数字。";
      errorBox.classList.remove("hidden");
      document.getElementById("classPin").focus();
      return;
    }

    const original = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span> 正在建课堂…';

    try {
      const response = await fetch("/api/classrooms", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": CSRF_TOKEN },
        credentials: "same-origin",
        body: JSON.stringify({ name, teacher_name: teacherName, pin, students }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) {
        throw new Error(data.error || "创建失败，请稍后再试。");
      }
      submitBtn.innerHTML = '<span class="spinner"></span> 正在进入工作台…';
      window.location.href = data.teacher_url || `/teacher/${data.code}`;
    } catch (error) {
      errorBox.textContent = error.message || "网络开小差了，请稍后再试。";
      errorBox.classList.remove("hidden");
      submitBtn.disabled = false;
      submitBtn.innerHTML = original;
    }
  });

  const header = document.getElementById("siteHeader");
  const onScroll = () => header.classList.toggle("scrolled", window.scrollY > 12);
  window.addEventListener("scroll", onScroll, { passive: true });
  onScroll();

  // Make every in-page anchor work even when the dialog is open.
  window.addEventListener("hashchange", () => {
    if (dialog.open) closeCreate();
  });

  if (window.location.hash === "#create") {
    setTimeout(openCreate, 120);
  }
})();
