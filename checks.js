// Stores the dashboard's fixed check identifiers and display names.
const CHECKS = Object.freeze({
  liveLocal: { id: "liveLocal", name: "실시간 전송건수 - 현재 DB" },
  liveWeb: { id: "liveWeb", name: "실시간 전송건수 - WEBDB" },
  delayed: { id: "delayed", name: "60분 이상 지연건수" },
  missing: { id: "missing", name: "실시간 누락건수" },
  unclosed: { id: "unclosed", name: "마감 안된건수" },
  bidLogMissing: { id: "bidLogMissing", name: "응찰로그 미전송건" },
});

// Returns whether a date key is a real calendar date in YYYYMMDD form.
function isDateKey(value) {
  if (!/^\d{8}$/.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(4, 6));
  const day = Number(value.slice(6, 8));
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

// Returns the local report date as YYYYMMDD, honoring the documented test override.
function getReportDateKey(testDate = process.env.DASHBOARD_TEST_DATE || "") {
  const value = testDate.trim();
  if (value) {
    if (!isDateKey(value)) throw new Error("DASHBOARD_TEST_DATE must be a valid YYYYMMDD date.");
    return value;
  }
  const today = new Date();
  const year = today.getFullYear();
  const month = String(today.getMonth() + 1).padStart(2, "0");
  const day = String(today.getDate()).padStart(2, "0");
  return `${year}${month}${day}`;
}

// Returns the date key for the calendar day following the supplied date.
function getNextDateKey(reportDate) {
  if (!isDateKey(reportDate)) throw new Error("Report date must be a valid YYYYMMDD date.");
  const date = new Date(Date.UTC(Number(reportDate.slice(0, 4)), Number(reportDate.slice(4, 6)) - 1, Number(reportDate.slice(6, 8))));
  date.setUTCDate(date.getUTCDate() + 1);
  return `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;
}

// Rejects linked-server names that could escape SQL Server identifier quoting.
function validateLinkedServer(value) {
  const name = (value || "").trim();
  if (name && !/^[A-Za-z0-9_.-]+$/.test(name)) {
    throw new Error("WEBDB linked-server name has unsupported characters.");
  }
  return name;
}

// Builds the count queries while keeping date values in bound parameters where supported.
function dailyChecks(reportDate, nextDate, linkedServer) {
  if (!isDateKey(reportDate) || !isDateKey(nextDate)) throw new Error("Invalid report date.");
  const server = validateLinkedServer(linkedServer);
  const checks = [
    {
      ...CHECKS.liveLocal,
      sql: "SELECT COUNT_BIG(*) AS COUNT_VALUE FROM NewHKCKsale.dbo.TBLSONGREAL WHERE IPHDATE = @reportDate",
      parameters: [{ name: "reportDate", value: reportDate }],
      detailAvailable: false,
    },
  ];

  if (server) {
    checks.push({
      ...CHECKS.liveWeb,
      sql: `SELECT COUNT_BIG(*) AS COUNT_VALUE FROM [${server}].NEWWEB.dbo.TBLSONGREAL2 WHERE IPHDATE = @reportDate`,
      parameters: [{ name: "reportDate", value: reportDate }],
      detailAvailable: false,
    });
  }

  const oracleCount = `SELECT COUNT(*) AS COUNT_VALUE FROM INFACE.DEAL_05 WHERE SDATE BETWEEN '${reportDate}' AND '${nextDate}' AND (TO_DATE(RECEIVE_TIME, 'YYYYMMDDHH24MISS') - TO_DATE(STIME, 'YYYYMMDDHH24MISS')) * 1440 >= 60`;
  checks.push({
    ...CHECKS.delayed,
    sql: `SELECT COUNT_VALUE FROM OPENQUERY([INFACE], '${oracleCount.replaceAll("'", "''")}')`,
    parameters: [],
    detailAvailable: true,
  });

  if (server) {
    checks.push({
      ...CHECKS.missing,
      sql: `SELECT COUNT_BIG(*) AS COUNT_VALUE FROM NewHKCKSale.dbo.TBLSONGREAL AS A WHERE A.IPHDATE BETWEEN @reportDate AND @nextDate AND A.RTNCODE = '03' AND NOT EXISTS (SELECT 1 FROM [${server}].NEWWEB.dbo.TBLSONGREAL2 AS B WHERE B.IPHDATE BETWEEN @reportDate AND @nextDate AND B.IPHDATE = A.IPHDATE AND B.IPHGUBN = A.IPHGUBN AND B.IPNUM = A.IPNUM AND B.SEQ = A.SEQ AND B.SENDSEQ = A.SENDSEQ)`,
      parameters: [
        { name: "reportDate", value: reportDate },
        { name: "nextDate", value: nextDate },
      ],
      detailAvailable: true,
    });
  }

  checks.push(
    {
      ...CHECKS.unclosed,
      sql: "SELECT COUNT_BIG(*) AS COUNT_VALUE FROM NewHKCKSale.dbo.TBLIPHA AS A LEFT JOIN NewHKCKSale.dbo.TBLACTIONLOG AS B ON B.IPHDATE = A.IPHDATE AND B.IPHGUBN = A.IPHGUBN AND B.IPNUM = A.IPNUM AND B.IPHDATE = @reportDate WHERE A.IPHDATE = @reportDate AND A.SALECLOSE = 'N' AND B.COMAPYN = 'Y'",
      parameters: [{ name: "reportDate", value: reportDate }],
      detailAvailable: true,
    },
    {
      ...CHECKS.bidLogMissing,
      sql: "SELECT COUNT_BIG(*) AS COUNT_VALUE FROM NEWHKCK.dbo.TBLACTIONLOG AS A WHERE A.IPHDATE = @reportDate AND RIGHT(A.IPHGUBN, 1) = '1' AND A.SENDEENTRYTIME IS NULL AND A.COMAPYN = 'Y'",
      parameters: [{ name: "reportDate", value: reportDate }],
      detailAvailable: true,
    },
  );
  return checks;
}

// Builds the on-demand detail queries; WEBDB-only detail is omitted if its link is unavailable.
function dailyDetailChecks(reportDate, nextDate, linkedServer) {
  if (!isDateKey(reportDate) || !isDateKey(nextDate)) throw new Error("Invalid report date.");
  const server = validateLinkedServer(linkedServer);
  const oracleRows = `SELECT STIME, RECEIVE_TIME, ROUND((TO_DATE(RECEIVE_TIME, 'YYYYMMDDHH24MISS') - TO_DATE(STIME, 'YYYYMMDDHH24MISS')) * 24, 2) AS MINGAP, SDATE, WONPYO, SEQ, BNAME, DANRANG, RANG, PRICE FROM INFACE.DEAL_05 WHERE SDATE BETWEEN '${reportDate}' AND '${nextDate}' AND (TO_DATE(RECEIVE_TIME, 'YYYYMMDDHH24MISS') - TO_DATE(STIME, 'YYYYMMDDHH24MISS')) * 1440 >= 60`;
  const details = {
    delayed: {
      sql: `SELECT * FROM OPENQUERY([INFACE], '${oracleRows.replaceAll("'", "''")}') AS D ORDER BY D.STIME, D.SDATE, D.WONPYO, D.SEQ OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      parameters: [],
    },
    unclosed: {
      sql: "SELECT * FROM (SELECT A.IPHDATE, A.IPHGUBN, A.IPNUM, B.COMAPYN, B.ACTIONRESULT, A.SALECLOSE, B.SEQ, B.LOGKEY, B.SALEJNG, B.SALEMONEY, B.NICEMONEY FROM NewHKCKSale.dbo.TBLIPHA AS A LEFT JOIN NewHKCKSale.dbo.TBLACTIONLOG AS B ON B.IPHDATE = A.IPHDATE AND B.IPHGUBN = A.IPHGUBN AND B.IPNUM = A.IPNUM AND B.IPHDATE = @reportDate WHERE A.IPHDATE = @reportDate AND A.SALECLOSE = 'N' AND B.COMAPYN = 'Y') AS D ORDER BY D.IPHDATE, D.IPHGUBN, D.IPNUM, D.SEQ OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY",
      parameters: [{ name: "reportDate", value: reportDate }],
    },
    bidLogMissing: {
      sql: "SELECT D.[정상적이지만 전송안된건], D.IPHDATE, D.IPHGUBN, D.IPNUM, D.A_SEQ, D.PANNO, D.NICEMONEY, D.NICEJNG, D.SALEDATETIME, D.SENDENTRY, D.SENDEENTRYTIME FROM (SELECT '' AS [정상적이지만 전송안된건], A.IPHDATE, A.IPHGUBN, A.IPNUM, A.SEQ AS A_SEQ, A.PANNO, A.NICEMONEY, A.NICEJNG, A.SALEDATETIME, A.SENDENTRY, A.SENDEENTRYTIME, A.LOGKEY FROM NEWHKCK.dbo.TBLACTIONLOG AS A WHERE A.IPHDATE = @reportDate AND RIGHT(A.IPHGUBN, 1) = '1' AND A.SENDEENTRYTIME IS NULL AND A.COMAPYN = 'Y') AS D ORDER BY D.IPHDATE, D.IPHGUBN, D.IPNUM, D.LOGKEY, D.A_SEQ OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY",
      parameters: [{ name: "reportDate", value: reportDate }],
    },
  };

  if (server) {
    details.missing = {
      sql: `SELECT * FROM (SELECT A.* FROM NewHKCKSale.dbo.TBLSONGREAL AS A WHERE A.IPHDATE BETWEEN @reportDate AND @nextDate AND A.RTNCODE = '03' AND NOT EXISTS (SELECT 1 FROM [${server}].NEWWEB.dbo.TBLSONGREAL2 AS B WHERE B.IPHDATE = A.IPHDATE AND B.IPHGUBN = A.IPHGUBN AND B.IPNUM = A.IPNUM AND B.SEQ = A.SEQ AND B.SENDSEQ = A.SENDSEQ)) AS D ORDER BY D.IPHDATE, D.IPHGUBN, D.IPNUM, D.SEQ, D.SENDSEQ OFFSET @offset ROWS FETCH NEXT @pageSize ROWS ONLY`,
      parameters: [
        { name: "reportDate", value: reportDate },
        { name: "nextDate", value: nextDate },
      ],
    };
  }
  return details;
}

// Exposes only the fixed query-building helpers needed by the server.
module.exports = { CHECKS, dailyChecks, dailyDetailChecks, getNextDateKey, getReportDateKey };
