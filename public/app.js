// Keeps the latest results in this browser session for status comparison and pagination.
let checkResults = [];
let selectedDetails = null;
let currentPage = 1;
let detailPageCount = 1;
// Caches loaded detail pages in this browser until a new count query is requested.
const detailCache = new Map();

// Collects the DOM elements used by this page.
const elements = {
  reportDate: document.getElementById("reportDate"),
  runChecks: document.getElementById("runChecks"),
  message: document.getElementById("message"),
  liveStatus: document.getElementById("liveStatus"),
  liveResults: document.getElementById("liveResults"),
  checkResults: document.getElementById("checkResults"),
  detailsPanel: document.getElementById("detailsPanel"),
  detailsTitle: document.getElementById("detailsTitle"),
  detailsPage: document.getElementById("detailsPage"),
  detailsMessage: document.getElementById("detailsMessage"),
  detailsTable: document.getElementById("detailsTable"),
  closeDetails: document.getElementById("closeDetails"),
  previousPage: document.getElementById("previousPage"),
  nextPage: document.getElementById("nextPage"),
};

// Shows plain text in a status area without interpreting it as HTML.
function setMessage(element, message, isError = false) {
  element.textContent = message;
  element.classList.toggle("error", isError);
}

// Creates a status badge whose label and class come from fixed application values.
function createBadge(label, state) {
  const badge = document.createElement("span");
  badge.className = `badge ${state}`;
  badge.textContent = label;
  return badge;
}

// Finds a result row by its fixed check identifier.
function resultFor(id) {
  return checkResults.find((result) => result.id === id);
}

// Formats an exact integer count without converting SQL COUNT_BIG to a floating-point value.
function formatCount(value) {
  return BigInt(value).toLocaleString("ko-KR");
}

// Checks whether a SQL count is positive without losing integer precision.
function hasPositiveCount(value) {
  return BigInt(value) > 0n;
}

// Returns the live comparison status without rounding COUNT_BIG values.
function liveSummary() {
  const local = resultFor("liveLocal");
  const web = resultFor("liveWeb");
  if (!local || !web) return { label: "비교 대기", state: "pending" };
  if (local.error || web.error) return { label: "비교 불가", state: "warning" };
  const localCount = BigInt(local.count);
  const webCount = BigInt(web.count);
  if (localCount === webCount) return { label: "정상", state: "normal" };
  if (webCount < localCount) return { label: "WEBDB 건수 부족", state: "issue" };
  return { label: "건수 불일치", state: "issue" };
}

// Displays the two live-transfer counts side by side.
function renderLiveResults() {
  // Applies the shared comparison state to both database count cards.
  const summary = liveSummary();
  elements.liveResults.replaceChildren();
  for (const [id, label] of [["liveLocal", "현재 DB"], ["liveWeb", "WEBDB"]]) {
    const card = document.createElement("div");
    card.className = `live-card ${summary.state}`;
    const caption = document.createElement("span");
    caption.className = "live-label";
    caption.textContent = label;
    const result = resultFor(id);
    const count = document.createElement("strong");
    count.className = "count";
    count.textContent = result ? (result.error || `COUNT: ${formatCount(result.count)}`) : "COUNT: -";
    card.append(caption, count);
    elements.liveResults.append(card);
  }
  const summaryBadge = createBadge(summary.label, summary.state);
  summaryBadge.id = "liveStatus";
  elements.liveStatus.replaceWith(summaryBadge);
  elements.liveStatus = summaryBadge;
}

// Creates one result row with a detail button only when the count is positive.
function renderCheckResult(result) {
  const row = document.createElement("div");
  row.className = "check-row";
  const name = document.createElement("span");
  name.className = "check-name";
  name.textContent = result.name;
  const right = document.createElement("div");
  right.className = "check-right";
  const count = document.createElement("span");
  count.textContent = result.error || `COUNT: ${formatCount(result.count)}`;
  const positiveCount = !result.error && hasPositiveCount(result.count);
  // Uses the same state for the row background and its text badge.
  const state = result.error ? "warning" : positiveCount ? "issue" : "normal";
  row.classList.add(state);
  right.append(count, createBadge(result.error ? "조회 오류" : positiveCount ? "확인 필요" : "정상", state));
  if (!result.error && result.detailAvailable && positiveCount) {
    const button = document.createElement("button");
    button.className = "secondary";
    button.type = "button";
    button.textContent = "상세보기";
    button.addEventListener("click", () => openDetails(result.id));
    right.append(button);
  }
  row.append(name, right);
  return row;
}

// Renders all check results in the configured display order.
function renderResults() {
  elements.checkResults.replaceChildren();
  const liveIds = new Set(["liveLocal", "liveWeb"]);
  for (const result of checkResults) {
    if (!liveIds.has(result.id)) elements.checkResults.append(renderCheckResult(result));
  }
  renderLiveResults();
}

// Requests counts only after the user presses the primary action.
async function runChecks() {
  elements.runChecks.disabled = true;
  detailCache.clear();
  elements.detailsPanel.hidden = true;
  selectedDetails = null;
  elements.checkResults.replaceChildren();
  setMessage(elements.message, "조회 중...");
  try {
    const response = await fetch("/api/checks", { method: "POST", cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "건수 조회에 실패했습니다.");
    checkResults = data.checks;
    renderResults();
    const hasErrors = checkResults.some((result) => result.error);
    setMessage(elements.message, hasErrors ? "조회 완료 - 확인이 필요한 항목이 있습니다." : "모든 건수 조회 완료");
  } catch (error) {
    setMessage(elements.message, error.message || "건수 조회에 실패했습니다.", true);
  } finally {
    elements.runChecks.disabled = false;
  }
}

// Requests one fixed-size detail page for the selected check.
async function loadDetailPage() {
  elements.previousPage.disabled = true;
  elements.nextPage.disabled = true;
  const cacheKey = `${selectedDetails}:${currentPage}`;
  const cachedRows = detailCache.get(cacheKey);
  if (cachedRows) {
    renderDetailTable(cachedRows);
    setMessage(elements.detailsMessage, cachedRows.length ? "" : "이 페이지에 표시할 상세 자료가 없습니다.");
    elements.previousPage.disabled = currentPage <= 1;
    elements.nextPage.disabled = currentPage >= detailPageCount;
    elements.detailsPage.textContent = `페이지 ${currentPage} / ${detailPageCount}`;
    return;
  }
  setMessage(elements.detailsMessage, "상세 자료 조회 중...");
  try {
    const response = await fetch(`/api/details/${encodeURIComponent(selectedDetails)}?page=${currentPage}`, { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "상세 자료 조회에 실패했습니다.");
    detailCache.set(cacheKey, data.rows);
    renderDetailTable(data.rows);
    setMessage(elements.detailsMessage, data.rows.length ? "" : "이 페이지에 표시할 상세 자료가 없습니다.");
  } catch (error) {
    elements.detailsTable.replaceChildren();
    setMessage(elements.detailsMessage, error.message || "상세 자료 조회에 실패했습니다.", true);
  } finally {
    elements.previousPage.disabled = currentPage <= 1;
    elements.nextPage.disabled = currentPage >= detailPageCount;
  }
  elements.detailsPage.textContent = `페이지 ${currentPage} / ${detailPageCount}`;
}

// Adds database field names and values as text nodes to prevent HTML injection.
function renderDetailTable(rows) {
  elements.detailsTable.replaceChildren();
  if (!rows.length) return;
  const columns = Object.keys(rows[0]);
  const head = document.createElement("thead");
  const headerRow = document.createElement("tr");
  for (const column of columns) {
    const cell = document.createElement("th");
    cell.textContent = column;
    headerRow.append(cell);
  }
  head.append(headerRow);
  const body = document.createElement("tbody");
  for (const row of rows) {
    const tableRow = document.createElement("tr");
    for (const column of columns) {
      const cell = document.createElement("td");
      const value = row[column];
      cell.textContent = value === null || value === undefined ? "" : String(value);
      tableRow.append(cell);
    }
    body.append(tableRow);
  }
  elements.detailsTable.append(head, body);
}

// Opens the selected detail panel and fetches its first page.
function openDetails(checkId) {
  const result = resultFor(checkId);
  if (!result || !result.detailAvailable || result.error || BigInt(result.count) <= 0n) return;
  selectedDetails = checkId;
  currentPage = 1;
  const totalPages = (BigInt(result.count) + 9n) / 10n;
  detailPageCount = Number(totalPages > 100001n ? 100001n : totalPages);
  elements.detailsTitle.textContent = `${result.name} 상세 자료`;
  elements.detailsPanel.hidden = false;
  elements.detailsPanel.scrollIntoView({ behavior: "smooth", block: "start" });
  loadDetailPage();
}

// Loads report date and supported checks without connecting to SQL Server.
async function loadDashboardConfig() {
  try {
    const response = await fetch("/api/config", { cache: "no-store" });
    const data = await response.json();
    if (!response.ok) throw new Error(data.error || "대시보드 설정을 불러오지 못했습니다.");
    elements.reportDate.textContent = `조회 기준일: ${data.date}${data.isTestDate ? " (테스트 날짜)" : ""}`;
    renderLiveResults();
    elements.checkResults.replaceChildren(...data.checks.filter((check) => !["liveLocal", "liveWeb"].includes(check.id)).map((check) => {
      const row = document.createElement("div");
      row.className = "check-row";
      const name = document.createElement("span");
      name.className = "check-name";
      name.textContent = check.name;
      const count = document.createElement("span");
      count.className = "muted";
      count.textContent = "조회 전";
      row.append(name, count);
      return row;
    }));
  } catch (error) {
    setMessage(elements.message, error.message || "대시보드 설정을 불러오지 못했습니다.", true);
  }
}

// Connects the page controls to their local actions.
elements.runChecks.addEventListener("click", runChecks);
elements.closeDetails.addEventListener("click", () => { elements.detailsPanel.hidden = true; selectedDetails = null; });
elements.previousPage.addEventListener("click", () => { if (currentPage > 1) { currentPage -= 1; loadDetailPage(); } });
elements.nextPage.addEventListener("click", () => { if (currentPage < detailPageCount) { currentPage += 1; loadDetailPage(); } });
loadDashboardConfig();
