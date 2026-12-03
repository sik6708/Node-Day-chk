// Loads the ODBC-backed SQL Server driver used by the existing Windows app.
const sql = require("mssql/msnodesqlv8");

// Keeps one small connection pool for the lifetime of this dashboard process.
let poolPromise;

// Parses an environment setting using a conservative yes/no convention.
function readBoolean(name, fallback) {
  const value = process.env[name];
  if (value === undefined || value.trim() === "") return fallback;
  return value.trim().toLowerCase() === "true" || value.trim().toLowerCase() === "yes";
}

// Reads and validates non-secret SQL Server settings without logging their values.
function getDatabaseConfig() {
  const server = (process.env.MSSQL_SERVER || "").trim();
  const database = (process.env.MSSQL_DATABASE || "").trim();
  // Matches Python's true-only parsing so "yes" does not switch authentication modes.
  const trustedConnection = (process.env.MSSQL_TRUSTED_CONNECTION || "false").trim().toLowerCase() === "true";
  const username = (process.env.MSSQL_USERNAME || "").trim();
  const password = process.env.MSSQL_PASSWORD || "";
  const queryTimeoutSeconds = Number.parseInt(process.env.MSSQL_QUERY_TIMEOUT_SECONDS || "30", 10);
  if (!server || !database) throw Object.assign(new Error("Missing database settings."), { code: "CONFIG" });
  if (!trustedConnection && (!username || !password)) throw Object.assign(new Error("Missing database credentials."), { code: "CONFIG" });
  if (!Number.isInteger(queryTimeoutSeconds) || queryTimeoutSeconds < 1 || queryTimeoutSeconds > 300) {
    throw Object.assign(new Error("Invalid query timeout setting."), { code: "CONFIG" });
  }
  return {
    server,
    database,
    user: trustedConnection ? undefined : username,
    password: trustedConnection ? undefined : password,
    driver: process.env.MSSQL_DRIVER || "ODBC Driver 17 for SQL Server",
    options: {
      trustedConnection,
      encrypt: readBoolean("MSSQL_ENCRYPT", true),
      trustServerCertificate: readBoolean("MSSQL_TRUST_SERVER_CERTIFICATE", false),
    },
    connectionTimeout: 5000,
    requestTimeout: queryTimeoutSeconds * 1000,
    pool: { max: 2, min: 0, idleTimeoutMillis: 30000 },
  };
}

// Connects lazily so opening the dashboard does not query the database.
async function getPool() {
  if (!poolPromise) {
    const pool = new sql.ConnectionPool(getDatabaseConfig());
    pool.on("error", () => console.error("Database pool error."));
    poolPromise = pool.connect().catch((error) => {
      poolPromise = undefined;
      throw error;
    });
  }
  return poolPromise;
}

// Runs one fixed, read-only query with typed parameters.
async function runQuery(query, page = undefined) {
  const pool = await getPool();
  const request = pool.request();
  for (const parameter of query.parameters || []) {
    const type = parameter.kind === "integer" ? sql.Int : sql.VarChar(8);
    request.input(parameter.name, type, parameter.value);
  }
  if (page) {
    request.input("offset", sql.Int, page.offset);
    request.input("pageSize", sql.Int, page.pageSize);
  }
  return request.query(query.sql);
}

// Returns a count result as text so JavaScript never rounds a SQL COUNT_BIG value.
async function runCount(query) {
  const result = await runQuery(query);
  const row = result.recordset && result.recordset[0];
  if (!row) throw new Error("Count query returned no row.");
  return String(Object.values(row)[0]);
}

// Returns one paginated detail result without loading the full result set.
async function runDetails(query, page) {
  const result = await runQuery(query, page);
  return result.recordset || [];
}

// Closes the shared pool cleanly when the app is stopped.
async function closePool() {
  if (!poolPromise) return;
  const pool = await poolPromise.catch(() => undefined);
  poolPromise = undefined;
  if (pool) await pool.close();
}

// Exposes only the query methods needed by the HTTP server.
module.exports = { closePool, getPool, runCount, runDetails };
