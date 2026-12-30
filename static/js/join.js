(() => {
  "use strict";
  const form = document.getElementById("joinClassForm");
  const codeInput = document.getElementById("joinCode");
  const nameInput = document.getElementById("studentName");
  const errorBox = document.getElementById("joinError");
  const submitBtn = document.getElementById("joinSubmitBtn");
  const CSRF_TOKEN = document.querySelector('meta[name="csrf-token"]')?.content || "";

  const params = new URLSearchParams(window.location.search);
  const prefill = params.get("code");
  if (prefill) codeInput.value = prefill.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 8);
  else codeInput.value = (localStorage.getItem("classflow_last_code") || "").toUpperCase();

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
    const name = nameInput.value.trim();

    if (!code) {
      showError("请先输入老师给出的课堂码。");
      codeInput.focus();
      return;
    }
    if (!name) {
      showError("请填写你的姓名。");
      nameInput.focus();
      return;
    }

    const original = submitBtn.innerHTML;
    submitBtn.disabled = true;
    submitBtn.innerHTML = '<span class="spinner"></span> 正在找到你的课堂…';

    try {
      const response = await fetch(`/api/classrooms/${encodeURIComponent(code)}/join`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-CSRF-Token": CSRF_TOKEN },
        credentials: "same-origin",
        body: JSON.stringify({ name }),
      });
      const data = await response.json().catch(() => ({}));
      if (!response.ok || !data.success) throw new Error(data.error || "加入课堂失败。");
      localStorage.setItem("classflow_last_code", code);
      window.location.href = data.student_url || `/student?code=${encodeURIComponent(code)}`;
    } catch (error) {
      showError(error.message || "网络开小差了，请稍后再试。");
      submitBtn.disabled = false;
      submitBtn.innerHTML = original;
    }
  });
})();
