// Uses only Node's built-in HTTP and filesystem modules for the web server.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { CHECKS, dailyChecks, dailyDetailChecks, getNextDateKey, getReportDateKey } = require("./checks");
const { closePool, getPool, runCount, runDetails } = require("./db");

// Resolves the static UI directory relative to this server file.
const publicDirectory = path.join(__dirname, "public");
// Maps explicit public URLs to files so requests cannot escape the UI directory.
const staticFiles = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/app.js", ["app.js", "text/javascript; charset=utf-8"]],
  ["/styles.css", ["styles.css", "text/css; charset=utf-8"]],
  ["/design-preview", ["design-preview.html", "text/html; charset=utf-8"]],
  ["/design-preview.css", ["design-preview.css", "text/css; charset=utf-8"]],
]);
// Sets the maximum number of detail rows per page.
const detailPageSize = 10;
// Caps page offsets to avoid unbounded database work from crafted URLs.
const maximumDetailOffset = 1_000_000;

// Returns a safe JSON representation for database values and dates.
function jsonValue(value) {
  if (typeof value === "bigint") return value.toString();
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(jsonValue);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, jsonValue(item)]));
  }
  return value;
}

// Sends a response with conservative browser security and caching headers.
function send(response, statusCode, contentType, body) {
  response.writeHead(statusCode, {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    "X-Frame-Options": "DENY",
    "Referrer-Policy": "no-referrer",
    "Content-Security-Policy": "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'",
  });
  response.end(body);
}

// Sends JSON without including detailed driver messages in client responses.
function sendJson(response, statusCode, body) {
  send(response, statusCode, "application/json; charset=utf-8", JSON.stringify(jsonValue(body)));
}

// Returns generic database error text while preserving the recognized permission error.
function databaseErrorMessage(error) {
  if (error && error.code === "CONFIG") return "DB 접속 설정을 확인하세요.";
  const numbers = [error && error.number, error && error.code, error && error.originalError && error.originalError.number];
  if (numbers.some((number) => Number(number) === 229)) return "SELECT 권한을 확인하세요 (229).";
  return "DB 연결 또는 SELECT 권한을 확인하세요.";
}

// Writes only allowlisted diagnostic fields so credentials and driver messages stay private.
function logBackendError(event, error, checkId = undefined) {
  const original = error && (error.originalError || error.cause);
  const entry = {
    timestamp: new Date().toISOString(),
    event,
    checkId,
    name: error && error.name,
    code: error && error.code,
    number: error && (error.number ?? (original && original.number)),
    state: error && (error.state ?? (original && original.state)),
  };
  console.error(JSON.stringify(Object.fromEntries(Object.entries(entry).filter(([, value]) => value !== undefined))));
}

// Replaces detail identifiers with a fixed route label before writing request logs.
function safeRequestRoute(requestUrl) {
  const pathname = new URL(requestUrl, "http://localhost").pathname;
  if (pathname.startsWith("/api/details/")) return "/api/details/:checkId";
  return pathname;
}

// Serves a small allowlist of static files from the public directory.
function serveStatic(urlPath, response) {
  const entry = staticFiles.get(urlPath);
  if (!entry) return false;
  const [fileName, contentType] = entry;
  const filePath = path.join(publicDirectory, fileName);
  fs.readFile(filePath, (error, contents) => {
    if (error) {
      send(response, 404, "text/plain; charset=utf-8", "파일을 찾을 수 없습니다.");
      return;
    }
    send(response, 200, contentType, contents);
  });
  return true;
}

// Returns server metadata needed to draw the initial, idle dashboard.
function getDashboardConfig() {
  const reportDate = getReportDateKey();
  const nextDate = getNextDateKey(reportDate);
  const linkedServer = process.env.WEBDB_LINKED_SERVER || "";
  const checks = dailyChecks(reportDate, nextDate, linkedServer);
  const details = dailyDetailChecks(reportDate, nextDate, linkedServer);
  return {
    date: `${reportDate.slice(0, 4)}-${reportDate.slice(4, 6)}-${reportDate.slice(6, 8)}`,
    isTestDate: Boolean((process.env.DASHBOARD_TEST_DATE || "").trim()),
    checks: Object.values(CHECKS).map(({ id, name }) => ({
      id,
      name,
      detailAvailable: Boolean(details[id] && checks.find((check) => check.id === id)?.detailAvailable),
    })),
  };
}

// Runs the configured count checks sequentially and returns per-check errors safely.
async function getCheckResults() {
  const reportDate = getReportDateKey();
  const nextDate = getNextDateKey(reportDate);
  const linkedServer = process.env.WEBDB_LINKED_SERVER || "";
  const checks = dailyChecks(reportDate, nextDate, linkedServer);
  const detailQueries = dailyDetailChecks(reportDate, nextDate, linkedServer);
  const results = [];
  const queryById = new Map(checks.map((check) => [check.id, check]));

  let connectionError = null;
  try {
    await getPool();
  } catch (error) {
    connectionError = error;
    logBackendError("db_connection_failed", error);
  }

  for (const check of Object.values(CHECKS)) {
    const query = queryById.get(check.id);
    if (!query) {
      const needsWebdb = check.id === CHECKS.liveWeb.id || check.id === CHECKS.missing.id;
      results.push({
        id: check.id,
        name: check.name,
        count: null,
        error: needsWebdb ? "WEBDB 연결 설정이 필요합니다." : "점검 쿼리를 찾을 수 없습니다.",
        detailAvailable: false,
      });
      continue;
    }
    if (connectionError) {
      results.push({
        id: query.id,
        name: query.name,
        count: null,
        error: databaseErrorMessage(connectionError),
        detailAvailable: false,
      });
      continue;
    }
    try {
      results.push({
        id: query.id,
        name: query.name,
        count: await runCount(query),
        error: null,
        detailAvailable: Boolean(detailQueries[query.id] && query.detailAvailable),
      });
    } catch (error) {
      logBackendError("db_count_failed", error, query.id);
      results.push({
        id: query.id,
        name: query.name,
        count: null,
        error: databaseErrorMessage(error),
        detailAvailable: false,
      });
    }
  }
  return results;
}

// Loads one allowlisted detail page using a fixed page size.
async function getDetailPage(url) {
  const checkId = url.pathname.split("/").at(-1);
  const pageValue = Number.parseInt(url.searchParams.get("page") || "1", 10);
  if (!Number.isInteger(pageValue) || pageValue < 1) throw Object.assign(new Error("Invalid page."), { statusCode: 400 });
  const offset = (pageValue - 1) * detailPageSize;
  if (offset > maximumDetailOffset) throw Object.assign(new Error("Page is too large."), { statusCode: 400 });

  const reportDate = getReportDateKey();
  const nextDate = getNextDateKey(reportDate);
  const detailQueries = dailyDetailChecks(reportDate, nextDate, process.env.WEBDB_LINKED_SERVER || "");
  const query = detailQueries[checkId];
  if (!query) throw Object.assign(new Error("Unknown detail check."), { statusCode: 404 });

  const rows = await runDetails(query, { offset, pageSize: detailPageSize });
  return {
    page: pageValue,
    pageSize: detailPageSize,
    rows,
  };
}

// Handles one local dashboard request without exposing arbitrary files or SQL.
async function handleRequest(request, response) {
  const url = new URL(request.url, "http://localhost");
  if (request.method === "GET" && serveStatic(url.pathname, response)) return;
  if (request.method === "GET" && url.pathname === "/api/config") {
    try {
      sendJson(response, 200, getDashboardConfig());
    } catch (error) {
      logBackendError("dashboard_config_failed", error);
      sendJson(response, 500, { error: "대시보드 설정을 확인하세요." });
    }
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/checks") {
    sendJson(response, 200, { checks: await getCheckResults() });
    return;
  }
  const detailMatch = url.pathname.match(/^\/api\/details\/([A-Za-z]+)$/);
  if (request.method === "GET" && detailMatch) {
    try {
      sendJson(response, 200, await getDetailPage(url));
    } catch (error) {
      const status = error.statusCode || 500;
      if (status === 500) logBackendError("db_detail_failed", error, detailMatch[1]);
      sendJson(response, status, { error: status === 400 || status === 404 ? error.message : databaseErrorMessage(error) });
    }
    return;
  }
  send(response, 404, "text/plain; charset=utf-8", "요청한 페이지를 찾을 수 없습니다.");
}

// Reads the server port and binds to the local machine unless explicitly configured otherwise.
function getServerOptions() {
  const port = Number.parseInt(process.env.DASHBOARD_PORT || "8503", 10);
  const host = (process.env.DASHBOARD_HOST || "127.0.0.1").trim();
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !host) throw new Error("Invalid server settings.");
  return { host, port };
}

// Creates the HTTP server and reports only the listener address, never database settings.
function startServer() {
  const options = getServerOptions();
  const server = http.createServer((request, response) => {
    // Records HTTP status and duration without client address, query string, or payload.
    const startedAt = Date.now();
    const route = safeRequestRoute(request.url || "/");
    response.on("finish", () => {
      console.log(JSON.stringify({
        timestamp: new Date().toISOString(),
        event: "http_request",
        method: request.method,
        route,
        status: response.statusCode,
        durationMs: Date.now() - startedAt,
      }));
    });
    handleRequest(request, response).catch((error) => {
      logBackendError("request_failed", error);
      if (!response.headersSent) sendJson(response, 500, { error: "요청 처리에 실패했습니다." });
      else response.destroy();
    });
  });
  server.listen(options.port, options.host, () => {
    console.log(`자료 전송 점검 화면이 ${options.host}:${options.port}에서 실행 중입니다.`);
  });
  process.on("SIGINT", async () => {
    server.close();
    await closePool();
    process.exit(0);
  });
  process.on("SIGTERM", async () => {
    server.close();
    await closePool();
    process.exit(0);
  });
}

// Starts only after the environment and test date have passed validation.
try {
  getReportDateKey();
  getServerOptions();
  startServer();
} catch (error) {
  console.error("서버 설정을 확인하세요.");
  process.exitCode = 1;
}
