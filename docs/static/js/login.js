(() => {
  "use strict";
  const form = document.getElementById("teacherLoginForm");
  const codeInput = document.getElementById("loginCode");
  const pinInput = document.getElementById("loginPin");
  const errorBox = document.getElementById("loginError");
  const submitBtn = document.getElementById("loginSubmitBtn");
  const CSRF_TOKEN = document.querySelector('meta[name="csrf-token"]')?.content || "";

  const prefill = new URLSearchParams(window.location.search).get("code");
  if (prefill) codeInput.value = prefill.toUpperCase();

  codeInput.addEventListener("input", () => {
    codeInput.value = codeInput.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  });

  const showError = (message) => {
    errorBox.textContent = message;
    errorBox.classList.remove("hidden");
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    errorBox.classList.add("hidden");
    const code = codeInput.value.trim().toUpperCase();
    const pin = pinInput.value.trim();
    if (!code) {
      showError("请输入课堂码。");
      codeInput.focus();
      return;
    }
    if (!pin) {
      showError("请输入管理密码。");
      pinInput.focus();
      return;
    }
    const original = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span> 正在验证…';
    try {
      const response = await fetch("/api/teacher/login", {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": CSRF_TOKEN },
        credentials: "same-origin",
        body: JSON.stringify({ code, pin }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || "登录失败，请稍后再试。");
      submitBtn.innerHTML = '<span class="spinner"></span> 正在进入课堂…';
      window.location.href = data.teacher_url || `/teacher/${data.code}`;
    } catch (error) {
      showError(error.message || "网络开小差了，请稍后再试。");
      submitBtn.disabled = false;
      submitBtn.innerHTML = original;
      pinInput.select();
    }
  });
})();
