const statusOptions = ["Inbox", "Processing", "Reviewed", "Archived"];
const typeLabels = {
  all: "全部类型",
  link: "链接",
  article: "文章",
  video_link: "视频链接",
  local_video: "本地视频",
  file: "本地文件",
  text: "文本"
};

const state = {
  resources: [],
  bundle: null,
  selectedId: null,
  focusMode: false,
  filters: { q: "", status: "all", type: "all" },
  health: { openaiConfigured: false, model: "" },
  error: ""
};

const app = document.querySelector("#app");
let captureTab = "link";

async function api(path, options = {}) {
  const response = await fetch(path, options);
  if (response.status === 204) return null;
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "请求失败");
  return data;
}

async function init() {
  state.health = await api("/api/health");
  await loadResources();
  render();
}

async function loadResources() {
  const params = new URLSearchParams();
  Object.entries(state.filters).forEach(([key, value]) => value && value !== "all" && params.set(key, value));
  state.resources = await api(`/api/resources?${params}`);
  if (!state.selectedId && state.resources[0]) state.selectedId = state.resources[0].id;
  if (state.selectedId) state.bundle = await api(`/api/resources/${state.selectedId}`);
}

async function selectResource(id) {
  state.selectedId = id;
  state.bundle = await api(`/api/resources/${id}`);
  state.error = "";
  render();
}

function render() {
  app.className = state.focusMode ? "app focus-mode" : "app";
  app.innerHTML = `
    ${state.focusMode ? "" : sidebarTemplate()}
    ${libraryTemplate()}
    ${detailTemplate()}
  `;
  bindEvents();
}

function sidebarTemplate() {
  const counts = Object.fromEntries(statusOptions.map((status) => [status, state.resources.filter((item) => item.status === status).length]));
  return `
    <aside class="sidebar">
      <div class="brand">
        <div class="brand-mark">${icon("brain")}</div>
        <div>
          <h1>资源消化工作台</h1>
          <p>${state.health.openaiConfigured ? `GPT 已配置 · ${escapeHtml(state.health.model)}` : "本地模式 · GPT 未配置"}</p>
        </div>
      </div>
      <form class="capture" id="capture-form">
        <div class="segmented">
          ${segmentButton("link", "link", "保存链接")}
          ${segmentButton("article", "book", "粘贴文章")}
          ${segmentButton("upload", "upload", "上传文件")}
          ${segmentButton("text", "note", "粘贴文本")}
        </div>
        <input name="title" placeholder="标题，可留空" />
        <input name="url" placeholder="复制链接粘贴到这里" />
        <textarea name="content" class="hidden" placeholder="正文、摘录或你想消化的材料"></textarea>
        <input name="file" class="hidden" type="file" />
        <input name="tags" placeholder="标签，用逗号分隔" />
        <button class="primary">${icon("plus")} 加入 Inbox</button>
      </form>
      <div class="filters">
        <label>${icon("search")}<input id="search" value="${escapeHtml(state.filters.q)}" placeholder="搜索标题、链接、正文、标签" /></label>
        <label>${icon("filter")}<select id="type-filter">${Object.entries(typeLabels).map(([value, label]) => `<option value="${value}" ${state.filters.type === value ? "selected" : ""}>${label}</option>`).join("")}</select></label>
      </div>
      <div class="status-grid">
        ${statusOptions.map((status) => `
          <button class="status ${state.filters.status === status ? "active" : ""}" data-status="${status}">
            ${statusIcon(status)}
            <strong>${counts[status] || 0}</strong>
            <small>${status}</small>
          </button>
        `).join("")}
      </div>
    </aside>
  `;
}

function segmentButton(tab, iconName, title) {
  return `<button type="button" class="${captureTab === tab ? "active" : ""}" data-tab="${tab}" title="${title}">${icon(iconName)}</button>`;
}

function libraryTemplate() {
  return `
    <section class="library">
      <div class="toolbar">
        <div>
          <p class="eyebrow">Library</p>
          <h2>${state.focusMode ? escapeHtml(state.bundle?.resource?.title || "专注模式") : "你的主动消化队列"}</h2>
        </div>
        <div class="toolbar-actions">
          <button class="icon-button" id="refresh" title="刷新">${icon("refresh")}</button>
          <button class="text-button" id="focus-toggle">${icon("focus")} ${state.focusMode ? "退出专注" : "专注模式"}</button>
        </div>
      </div>
      ${state.focusMode ? "" : `<div class="resource-list">${state.resources.map(resourceCard).join("") || emptyState()}</div>`}
    </section>
  `;
}

function resourceCard(resource) {
  return `
    <button class="resource-card ${resource.id === state.selectedId ? "active" : ""}" data-id="${resource.id}">
      <div class="type-icon">${resource.type.includes("video") ? icon("video") : resource.type === "file" ? icon("file") : icon("book")}</div>
      <div>
        <strong>${escapeHtml(resource.title)}</strong>
        <p>${escapeHtml(resource.source_platform || resource.url || "本地材料")}</p>
        <div class="meta">
          <span>${escapeHtml(typeLabels[resource.type] || resource.type)}</span>
          <span>${resource.status}</span>
          ${resource.tags.slice(0, 3).map((tag) => `<span>${escapeHtml(tag)}</span>`).join("")}
        </div>
      </div>
    </button>
  `;
}

function detailTemplate() {
  const bundle = state.bundle;
  if (!bundle?.resource) return `<section class="detail empty-detail">${emptyState()}</section>`;
  const resource = bundle.resource;
  return `
    <section class="detail ${state.focusMode ? "detail-focus" : ""}">
      <div class="detail-header">
        <div>
          <p class="eyebrow">${escapeHtml(typeLabels[resource.type] || resource.type)}</p>
          <input class="title-input" id="title-input" value="${escapeAttr(resource.title)}" />
        </div>
        <select id="status-select">${statusOptions.map((status) => `<option ${resource.status === status ? "selected" : ""}>${status}</option>`).join("")}</select>
      </div>
      <div class="content-viewer">
        ${filePreview(resource)}
        ${resource.url ? `<a class="external-link" href="${escapeAttr(resource.url)}" target="_blank" rel="noreferrer">${icon("play")} 打开原始资源</a>` : ""}
        <textarea class="content-editor" id="content-editor" placeholder="粘贴文章正文、视频字幕、关键摘录或你自己的理解。GPT 消化只会基于这里、笔记和你导入的聊天片段工作。">${escapeHtml(resource.content || "")}</textarea>
      </div>
      <div class="coach-panel">
        ${gptHint()}
        <div class="coach-controls">
          <select id="digest-mode">
            <option value="overview">总体消化</option>
            <option value="understood">我已经看懂</option>
            <option value="confused">我没看懂</option>
            <option value="deeper">我想深挖</option>
          </select>
          <button class="primary" id="digest-button">${icon("brain")} GPT 消化</button>
        </div>
        ${state.error ? `<p class="error">${escapeHtml(state.error)}</p>` : ""}
        ${bundle.digests.map((item) => `
          <article class="digest">
            <div>${icon("brain")}<span>${escapeHtml(item.mode)}</span><time>${escapeHtml(item.created_at)}</time></div>
            <pre>${escapeHtml(item.body)}</pre>
          </article>
        `).join("")}
      </div>
      <div class="side-by-side">
        <form class="mini-form" id="note-form">
          <h3>${icon("note")} 笔记</h3>
          <textarea name="body" placeholder="写下高亮、疑问、下一步行动"></textarea>
          <button>保存笔记</button>
          ${bundle.notes.map((item) => `<p class="saved">${escapeHtml(item.body)}</p>`).join("")}
        </form>
        <form class="mini-form" id="chat-form">
          <h3>${icon("message")} ChatGPT 片段</h3>
          <input name="title" placeholder="片段标题" />
          <textarea name="body" placeholder="粘贴相关聊天记录"></textarea>
          <button>关联片段</button>
          ${bundle.chatContexts.map((item) => `<p class="saved"><strong>${escapeHtml(item.title)}</strong><br />${escapeHtml(item.body)}</p>`).join("")}
        </form>
      </div>
    </section>
  `;
}

function filePreview(resource) {
  if (!resource.file_path) return "";
  if (resource.type === "local_video") return `<video src="${escapeAttr(resource.file_path)}" controls></video>`;
  return `
    <a class="external-link" href="${escapeAttr(resource.file_path)}" target="_blank" rel="noreferrer">
      ${icon("file")} 打开/下载本地文件
    </a>
  `;
}

function gptHint() {
  if (!state.health.openaiConfigured) {
    return `<p class="hint">GPT 未配置：复制 .env.example 为 .env，填入 OPENAI_API_KEY 后重启服务，按钮才会真正生成内容。</p>`;
  }
  return `<p class="hint">GPT 接口：${escapeHtml(state.health.openaiBaseUrl || "https://api.openai.com/v1")}。如果生成超时，请在 .env 设置可访问的 OPENAI_BASE_URL。</p>`;
}

function bindEvents() {
  document.querySelectorAll("[data-id]").forEach((button) => button.addEventListener("click", () => selectResource(Number(button.dataset.id))));
  document.querySelector("#refresh")?.addEventListener("click", async () => { await loadResources(); render(); });
  document.querySelector("#focus-toggle")?.addEventListener("click", () => { state.focusMode = !state.focusMode; render(); });
  document.querySelectorAll("[data-status]").forEach((button) => button.addEventListener("click", async () => {
    state.filters.status = button.dataset.status;
    await loadResources();
    render();
  }));
  document.querySelector("#search")?.addEventListener("input", debounce(async (event) => {
    state.filters.q = event.target.value;
    await loadResources();
    render();
  }, 250));
  document.querySelector("#type-filter")?.addEventListener("change", async (event) => {
    state.filters.type = event.target.value;
    await loadResources();
    render();
  });
  document.querySelectorAll("[data-tab]").forEach((button) => button.addEventListener("click", () => {
    captureTab = button.dataset.tab;
    render();
    syncCaptureInputs();
  }));
  syncCaptureInputs();
  document.querySelector("#capture-form")?.addEventListener("submit", submitCapture);
  document.querySelector("#title-input")?.addEventListener("change", (event) => patchResource({ title: event.target.value }));
  document.querySelector("#status-select")?.addEventListener("change", (event) => patchResource({ status: event.target.value }));
  document.querySelector("#content-editor")?.addEventListener("change", (event) => patchResource({ content: event.target.value }));
  document.querySelector("#digest-button")?.addEventListener("click", createDigest);
  document.querySelector("#note-form")?.addEventListener("submit", (event) => submitChild(event, "notes"));
  document.querySelector("#chat-form")?.addEventListener("submit", (event) => submitChild(event, "chat-contexts"));
}

function syncCaptureInputs() {
  const form = document.querySelector("#capture-form");
  if (!form) return;
  form.url.classList.toggle("hidden", captureTab === "upload" || captureTab === "text");
  form.content.classList.toggle("hidden", !(captureTab === "article" || captureTab === "text"));
  form.file.classList.toggle("hidden", captureTab !== "upload");
}

async function submitCapture(event) {
  event.preventDefault();
  state.error = "";
  const form = event.currentTarget;
  try {
    if (captureTab === "upload") {
      const body = new FormData();
      body.set("title", form.title.value);
      body.set("tags", form.tags.value);
      if (form.file.files[0]) body.set("file", form.file.files[0]);
      const created = await api("/api/resources/upload", { method: "POST", body });
      state.selectedId = created.resource.id;
    } else {
      const created = await api("/api/resources", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: form.title.value,
          url: form.url.value,
          content: form.content.value,
          tags: form.tags.value,
          type: captureTab === "article" ? "article" : captureTab === "text" ? "text" : undefined
        })
      });
      state.selectedId = created.resource.id;
    }
    form.reset();
    await loadResources();
  } catch (error) {
    state.error = error.message;
  }
  render();
}

async function patchResource(payload) {
  if (!state.bundle?.resource) return;
  state.bundle = await api(`/api/resources/${state.bundle.resource.id}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await loadResources();
  render();
}

async function submitChild(event, child) {
  event.preventDefault();
  if (!state.bundle?.resource) return;
  const form = event.currentTarget;
  const payload = child === "notes"
    ? { body: form.body.value }
    : { title: form.title.value, body: form.body.value };
  state.bundle = await api(`/api/resources/${state.bundle.resource.id}/${child}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload)
  });
  await loadResources();
  render();
}

async function createDigest() {
  if (!state.bundle?.resource) return;
  state.error = "";
  const button = document.querySelector("#digest-button");
  button.disabled = true;
  button.textContent = "生成中...";
  try {
    state.bundle = await api(`/api/resources/${state.bundle.resource.id}/digest`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ mode: document.querySelector("#digest-mode").value })
    });
  } catch (error) {
    state.error = error.message;
  }
  await loadResources();
  render();
}

function statusIcon(status) {
  if (status === "Inbox") return icon("inbox");
  if (status === "Processing") return icon("book");
  if (status === "Reviewed") return icon("check");
  return icon("archive");
}

function icon(name) {
  const icons = {
    archive: "M20 7h-16v13h16v-13ZM3 3h18v4h-18v-4ZM9 11h6",
    book: "M4 19.5c0-1.4 1.1-2.5 2.5-2.5h13.5M4 4.5c0-1.4 1.1-2.5 2.5-2.5h13.5v20h-13.5c-1.4 0-2.5-1.1-2.5-2.5v-15Z",
    brain: "M9 3c-2 0-3.5 1.5-3.5 3.5 0 .5.1 1 .3 1.4-1.6.5-2.8 2-2.8 3.8 0 1.4.8 2.7 1.9 3.4-.2.4-.4.9-.4 1.4 0 2 1.5 3.5 3.5 3.5 1.1 0 2-.5 2.6-1.2M15 3c2 0 3.5 1.5 3.5 3.5 0 .5-.1 1-.3 1.4 1.6.5 2.8 2 2.8 3.8 0 1.4-.8 2.7-1.9 3.4.2.4.4.9.4 1.4 0 2-1.5 3.5-3.5 3.5-1.1 0-2-.5-2.6-1.2M12 4v16",
    check: "M20 6 9 17l-5-5",
    file: "M14 2h-8a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-12zM14 2v6h6",
    filter: "M3 5h18M6 12h12M10 19h4",
    focus: "M4 9v-5h5M20 9v-5h-5M4 15v5h5M20 15v5h-5",
    inbox: "M22 12h-6l-2 3h-4l-2-3h-6M5 5h14l3 7v7h-20v-7l3-7Z",
    link: "M10 13a5 5 0 0 0 7.1 0l2-2a5 5 0 0 0-7.1-7.1l-1.1 1.1M14 11a5 5 0 0 0-7.1 0l-2 2a5 5 0 0 0 7.1 7.1l1.1-1.1",
    message: "M21 15a4 4 0 0 1-4 4h-9l-5 3v-16a4 4 0 0 1 4-4h10a4 4 0 0 1 4 4v9Z",
    note: "M4 4h16v16h-16zM8 8h8M8 12h8M8 16h5",
    play: "M8 5v14l11-7z",
    plus: "M12 5v14M5 12h14",
    refresh: "M21 12a9 9 0 1 1-2.6-6.4M21 3v6h-6",
    search: "M21 21l-4.3-4.3M10.5 18a7.5 7.5 0 1 1 0-15 7.5 7.5 0 0 1 0 15Z",
    upload: "M12 3v12M7 8l5-5 5 5M5 21h14",
    video: "M3 7h13v10h-13zM16 10l5-3v10l-5-3"
  };
  return `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="${icons[name]}" /></svg>`;
}

function emptyState() {
  return `<div class="empty-state">${icon("inbox")}<strong>还没有资源</strong><p>把链接、文章、视频、文件或文本放进 Inbox，开始主动消化。</p></div>`;
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "\"": "&quot;", "'": "&#39;" }[char]));
}

function escapeAttr(value) {
  return escapeHtml(value).replace(/`/g, "&#96;");
}

function debounce(fn, ms) {
  let timer;
  return (...args) => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

init().catch((error) => {
  app.innerHTML = `<pre>${escapeHtml(error.stack || error.message)}</pre>`;
});
