import { DatabaseSync } from "node:sqlite";
import { createServer } from "node:http";
import { createReadStream, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = join(__dirname, "..");
const dataDir = join(rootDir, "data");
const uploadDir = join(rootDir, "uploads");
const publicDir = join(rootDir, "public");
mkdirSync(dataDir, { recursive: true });
mkdirSync(uploadDir, { recursive: true });

const env = loadEnv(join(rootDir, ".env"));
const port = Number(env.PORT || process.env.PORT || 8787);
const db = new DatabaseSync(join(dataDir, "workbench.sqlite"));

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS resources (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    type TEXT NOT NULL CHECK (type IN ('link', 'article', 'video_link', 'local_video', 'text')),
    status TEXT NOT NULL DEFAULT 'Inbox' CHECK (status IN ('Inbox', 'Processing', 'Reviewed', 'Archived')),
    url TEXT,
    source_platform TEXT,
    file_path TEXT,
    content TEXT,
    tags TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS digests (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    mode TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
  CREATE TABLE IF NOT EXISTS chat_contexts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    resource_id INTEGER NOT NULL REFERENCES resources(id) ON DELETE CASCADE,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
  );
`);

if (process.argv.includes("--check")) {
  console.log("Schema OK");
  process.exit(0);
}

createServer(async (req, res) => {
  try {
    const url = new URL(req.url || "/", `http://${req.headers.host}`);
    if (url.pathname.startsWith("/api/")) return await handleApi(req, res, url);
    if (url.pathname.startsWith("/uploads/")) return serveUpload(res, url.pathname);
    return servePublic(res, url.pathname);
  } catch (error) {
    console.error(error);
    sendJson(res, 500, { error: error.message || "Internal server error" });
  }
}).listen(port, "127.0.0.1", () => {
  console.log(`个人资源消化工作台: http://127.0.0.1:${port}`);
  if (!env.OPENAI_API_KEY && !process.env.OPENAI_API_KEY) {
    console.log("GPT 消化未启用：复制 .env.example 为 .env 并设置 OPENAI_API_KEY。");
  }
});

async function handleApi(req, res, url) {
  if (req.method === "GET" && url.pathname === "/api/health") {
    return sendJson(res, 200, { ok: true, openaiConfigured: Boolean(apiKey()) });
  }

  if (req.method === "GET" && url.pathname === "/api/resources") {
    const q = String(url.searchParams.get("q") || "").trim();
    const status = String(url.searchParams.get("status") || "all");
    const type = String(url.searchParams.get("type") || "all");
    const params = [];
    const where = [];
    if (q) {
      params.push(`%${q}%`, `%${q}%`, `%${q}%`, `%${q}%`);
      where.push("(title LIKE ? OR url LIKE ? OR content LIKE ? OR tags LIKE ?)");
    }
    if (status !== "all") {
      params.push(status);
      where.push("status = ?");
    }
    if (type !== "all") {
      params.push(type);
      where.push("type = ?");
    }
    const sql = `SELECT * FROM resources ${where.length ? `WHERE ${where.join(" AND ")}` : ""} ORDER BY updated_at DESC`;
    return sendJson(res, 200, db.prepare(sql).all(...params).map(rowToResource));
  }

  if (req.method === "POST" && url.pathname === "/api/resources") {
    const body = await readJson(req);
    const resourceUrl = String(body.url || "").trim();
    const title = String(body.title || "").trim() || safeHost(resourceUrl) || "未命名资源";
    const type = inferType(resourceUrl, body.type);
    const tags = parseTags(body.tags);
    const result = db.prepare(`
      INSERT INTO resources (title, type, status, url, source_platform, content, tags)
      VALUES (?, ?, ?, ?, ?, ?, ?)
    `).run(
      title,
      type,
      body.status || "Inbox",
      resourceUrl || null,
      String(body.sourcePlatform || safeHost(resourceUrl) || "").trim() || null,
      String(body.content || "").trim() || null,
      JSON.stringify(tags)
    );
    return sendJson(res, 201, getResourceBundle(result.lastInsertRowid));
  }

  if (req.method === "POST" && url.pathname === "/api/resources/upload") {
    const upload = await readMultipart(req);
    if (!upload.file) return sendJson(res, 400, { error: "Missing file" });
    const safeExt = extname(upload.file.filename).toLowerCase();
    const storedName = `${Date.now()}-${Math.random().toString(16).slice(2)}${safeExt}`;
    writeFileSync(join(uploadDir, storedName), upload.file.data);
    const result = db.prepare(`
      INSERT INTO resources (title, type, status, file_path, source_platform, tags)
      VALUES (?, 'local_video', 'Inbox', ?, 'local', ?)
    `).run(
      String(upload.fields.title || upload.file.filename || "本地视频").trim(),
      `/uploads/${storedName}`,
      JSON.stringify(parseTags(upload.fields.tags))
    );
    return sendJson(res, 201, getResourceBundle(result.lastInsertRowid));
  }

  const resourceMatch = url.pathname.match(/^\/api\/resources\/(\d+)(?:\/(notes|chat-contexts|digest))?$/);
  if (!resourceMatch) return sendJson(res, 404, { error: "Not found" });

  const id = Number(resourceMatch[1]);
  const child = resourceMatch[2];

  if (req.method === "GET" && !child) {
    const bundle = getResourceBundle(id);
    return bundle ? sendJson(res, 200, bundle) : sendJson(res, 404, { error: "Resource not found" });
  }

  if (req.method === "PATCH" && !child) {
    const current = getResource(id);
    if (!current) return sendJson(res, 404, { error: "Resource not found" });
    const body = await readJson(req);
    db.prepare(`
      UPDATE resources
      SET title = ?, type = ?, status = ?, url = ?, source_platform = ?, content = ?, tags = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      body.title ?? current.title,
      body.type ?? current.type,
      body.status ?? current.status,
      body.url ?? current.url,
      body.sourcePlatform ?? current.source_platform,
      body.content ?? current.content,
      JSON.stringify(body.tags ? parseTags(body.tags) : current.tags),
      id
    );
    return sendJson(res, 200, getResourceBundle(id));
  }

  if (req.method === "DELETE" && !child) {
    db.prepare("DELETE FROM resources WHERE id = ?").run(id);
    res.writeHead(204);
    return res.end();
  }

  if (req.method === "POST" && child === "notes") {
    if (!getResource(id)) return sendJson(res, 404, { error: "Resource not found" });
    const body = await readJson(req);
    const note = String(body.body || "").trim();
    if (!note) return sendJson(res, 400, { error: "Note body is required" });
    db.prepare("INSERT INTO notes (resource_id, body) VALUES (?, ?)").run(id, note);
    touchResource(id);
    return sendJson(res, 201, getResourceBundle(id));
  }

  if (req.method === "POST" && child === "chat-contexts") {
    if (!getResource(id)) return sendJson(res, 404, { error: "Resource not found" });
    const body = await readJson(req);
    const content = String(body.body || "").trim();
    if (!content) return sendJson(res, 400, { error: "Chat context body is required" });
    db.prepare("INSERT INTO chat_contexts (resource_id, title, body) VALUES (?, ?, ?)").run(id, String(body.title || "ChatGPT 片段").trim(), content);
    touchResource(id);
    return sendJson(res, 201, getResourceBundle(id));
  }

  if (req.method === "POST" && child === "digest") {
    return await createDigest(req, res, id);
  }

  return sendJson(res, 405, { error: "Method not allowed" });
}

async function createDigest(req, res, id) {
  const bundle = getResourceBundle(id);
  if (!bundle) return sendJson(res, 404, { error: "Resource not found" });
  if (!apiKey()) return sendJson(res, 400, { error: "OPENAI_API_KEY is not configured. Copy .env.example to .env and set it first." });

  const requestBody = await readJson(req);
  const mode = String(requestBody.mode || "overview");
  const resource = bundle.resource;
  const notes = bundle.notes.map((note) => note.body).join("\n\n");
  const chat = bundle.chatContexts.map((ctx) => `【${ctx.title}】\n${ctx.body}`).join("\n\n");
  const prompt = [
    "你是一个中文个人知识消化教练。请帮助用户把一个收藏资源变成可复看、可提问、可行动的材料。",
    `消化模式：${mode}`,
    `资源标题：${resource.title}`,
    `资源类型：${resource.type}`,
    `资源链接：${resource.url || "无"}`,
    `资源正文/摘录：${resource.content || "用户尚未粘贴正文，请基于标题、链接、笔记和聊天片段谨慎处理。"}`,
    `用户笔记：${notes || "无"}`,
    `相关 ChatGPT 聊天片段：${chat || "无"}`,
    "请输出：1. 三句话摘要；2. 核心观点；3. 可能的反方观点；4. 行动项；5. 复看问题；6. 下一步追问建议。"
  ].join("\n\n");

  const response = await fetch("https://api.openai.com/v1/chat/completions", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey()}`,
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      model: env.OPENAI_MODEL || process.env.OPENAI_MODEL || "gpt-4.1-mini",
      messages: [{ role: "user", content: prompt }]
    })
  });

  const data = await response.json();
  if (!response.ok) return sendJson(res, response.status, { error: data.error?.message || "OpenAI request failed" });
  const digest = data.choices?.[0]?.message?.content || "没有生成内容。";
  db.prepare("INSERT INTO digests (resource_id, mode, body) VALUES (?, ?, ?)").run(id, mode, digest);
  touchResource(id);
  return sendJson(res, 201, getResourceBundle(id));
}

function getResource(id) {
  return rowToResource(db.prepare("SELECT * FROM resources WHERE id = ?").get(id));
}

function getResourceBundle(id) {
  const resource = getResource(id);
  if (!resource) return null;
  return {
    resource,
    notes: db.prepare("SELECT * FROM notes WHERE resource_id = ? ORDER BY created_at DESC").all(id),
    digests: db.prepare("SELECT * FROM digests WHERE resource_id = ? ORDER BY created_at DESC").all(id),
    chatContexts: db.prepare("SELECT * FROM chat_contexts WHERE resource_id = ? ORDER BY created_at DESC").all(id)
  };
}

function rowToResource(row) {
  return row ? { ...row, tags: JSON.parse(row.tags || "[]") } : null;
}

function touchResource(id) {
  db.prepare("UPDATE resources SET updated_at = CURRENT_TIMESTAMP WHERE id = ?").run(id);
}

function inferType(url, explicitType) {
  if (explicitType) return explicitType;
  if (!url) return "text";
  const host = safeHost(url);
  if (/youtube|youtu\.be|bilibili|vimeo|douyin|tiktok|xiaohongshu/.test(host)) return "video_link";
  return "link";
}

function safeHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return "";
  }
}

function parseTags(value) {
  if (Array.isArray(value)) return value.map(String).map((tag) => tag.trim()).filter(Boolean);
  if (!value) return [];
  return String(value).split(",").map((tag) => tag.trim()).filter(Boolean);
}

function sendJson(res, status, body) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(body));
}

async function readJson(req) {
  const text = await readText(req);
  return text ? JSON.parse(text) : {};
}

function readText(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function readMultipart(req) {
  const contentType = req.headers["content-type"] || "";
  const boundary = contentType.match(/boundary=(.+)$/)?.[1];
  if (!boundary) return { fields: {}, file: null };
  const body = Buffer.from(await readArrayBuffer(req));
  const parts = body.toString("binary").split(`--${boundary}`);
  const fields = {};
  let file = null;

  for (const part of parts) {
    if (!part.includes("Content-Disposition")) continue;
    const [rawHeaders, rawContent] = part.split("\r\n\r\n");
    if (!rawContent) continue;
    const name = rawHeaders.match(/name="([^"]+)"/)?.[1];
    const filename = rawHeaders.match(/filename="([^"]*)"/)?.[1];
    const contentBinary = rawContent.slice(0, -2);
    if (filename) {
      file = { filename, data: Buffer.from(contentBinary, "binary") };
    } else if (name) {
      fields[name] = Buffer.from(contentBinary, "binary").toString("utf8");
    }
  }
  return { fields, file };
}

function readArrayBuffer(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function servePublic(res, pathname) {
  const filePath = pathname === "/" ? join(publicDir, "index.html") : safePublicPath(publicDir, pathname);
  if (!filePath || !existsSync(filePath)) return sendStatic(res, join(publicDir, "index.html"));
  return sendStatic(res, filePath);
}

function serveUpload(res, pathname) {
  const filePath = safePublicPath(rootDir, pathname);
  if (!filePath || !filePath.startsWith(normalize(uploadDir)) || !existsSync(filePath)) return sendJson(res, 404, { error: "Not found" });
  return sendStatic(res, filePath);
}

function safePublicPath(base, pathname) {
  const filePath = normalize(join(base, decodeURIComponent(pathname)));
  return filePath.startsWith(normalize(base)) ? filePath : null;
}

function sendStatic(res, filePath) {
  const type = contentType(filePath);
  res.writeHead(200, { "Content-Type": type });
  createReadStream(filePath).pipe(res);
}

function contentType(filePath) {
  const ext = extname(filePath).toLowerCase();
  return {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mp4": "video/mp4",
    ".webm": "video/webm",
    ".mov": "video/quicktime"
  }[ext] || "application/octet-stream";
}

function loadEnv(path) {
  if (!existsSync(path)) return {};
  return Object.fromEntries(
    readFileSync(path, "utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#") && line.includes("="))
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      })
  );
}

function apiKey() {
  return env.OPENAI_API_KEY || process.env.OPENAI_API_KEY;
}
