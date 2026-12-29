import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { load } from "cheerio";

const FUNDS_URL = "https://holdmybitcoin.com/etf-flows/";
const HISTORY_URL = "https://marketmood.lobbykit.net/spot-etf-flows/";
const RECENT_URL = "https://finorabot.com/bitcoin-etf-flows/";
const FILE = path.join(process.cwd(), "data", "etf-flow.json");
const TICKERS = ["IBIT", "FBTC", "BITB", "TBIT", "BTCO", "EZBC", "BRRR", "HODL", "BTCW", "MSBT", "GBTC", "BTC"];
const DISPLAY_TICKERS = ["IBIT", "FBTC", "TBIT", "BITB", "GBTC"];

function dateIso(value) {
  const time = Date.parse(value.trim() + " 00:00:00 GMT");
  if (!Number.isFinite(time)) throw new Error("Invalid ETF session date: " + value);
  return new Date(time).toISOString().slice(0, 10);
}

function amount(value) {
  const clean = value.trim().replaceAll(",", "").replaceAll("−", "-").replaceAll("$", "").replace(/M$/i, "");
  if (!/^[+-]?\d+(?:\.\d+)?$/.test(clean)) throw new Error("Missing or invalid ETF amount: " + value);
  return Number(clean);
}

const money = (value) => (value > 0 ? "+" : value < 0 ? "-" : "") + "$" + Math.abs(value).toFixed(1) + "M";
const signal = (value) => value > 0 ? "Bullish" : value < 0 ? "Bearish" : "Neutral";

export function parseFunds(html) {
  const $ = load(html);
  const table = $("table").filter((_, el) => $(el).find("thead th").first().text().trim() === "Date").first();
  const headers = table.find("thead th").map((_, el) => $(el).text().trim()).get();
  if (headers.join("|") !== ["Date", ...TICKERS, "Total"].join("|")) throw new Error("ETF fund table headers changed");
  const rows = [];
  table.find("tbody tr").each((_, el) => {
    const cells = $(el).find("td").map((_, cell) => $(cell).text().trim()).get();
    if (cells.length !== headers.length) throw new Error("Incomplete ETF fund row");
    // A new US session can appear before every issuer has reported. Keep the
    // previous complete session until both sources agree on the new one.
    if (cells.slice(1).some((value) => /^[–—-]$/.test(value))) return;
    const funds = Object.fromEntries(TICKERS.map((ticker, i) => [ticker, amount(cells[i + 1])]));
    const total = amount(cells.at(-1));
    const sum = Object.values(funds).reduce((a, b) => a + b, 0);
    if (Math.abs(sum - total) > 0.25) throw new Error("ETF fund total mismatch for " + cells[0]);
    rows.push({ date: dateIso(cells[0]), funds, total });
  });
  if (!rows.length) throw new Error("No ETF fund rows found");
  return rows;
}

export function parseHistory(html) {
  const $ = load(html);
  const table = $("table").filter((_, el) => $(el).find("thead th").map((_, th) => $(th).text().trim()).get().join("|") === "Date|Net flow").first();
  if (table.length !== 1) throw new Error("Finalized ETF history table missing");
  const rows = table.find("tbody tr").map((_, el) => {
    const cells = $(el).find("td").map((_, cell) => $(cell).text().trim()).get();
    if (cells.length !== 2) throw new Error("Incomplete ETF history row");
    return { date: dateIso(cells[0]), total: amount(cells[1]) };
  }).get();
  if (rows.length < 30) throw new Error("Fewer than 30 finalized ETF sessions available");
  if (new Set(rows.map((row) => row.date)).size !== rows.length) throw new Error("Duplicate ETF session date");
  if (rows.some((row, i) => i && row.date >= rows[i - 1].date)) throw new Error("ETF history is not newest first");
  return rows;
}

export function parseRecentHistory(html) {
  const $ = load(html);
  const table = $("table").filter((_, el) => $(el).find("thead th").map((_, th) => $(th).text().trim()).get().join("|") === "Trading day|Bitcoin ETFs|Ethereum ETFs").first();
  if (table.length !== 1) throw new Error("Recent ETF history table missing");
  const rows = table.find("tbody tr").map((_, el) => {
    const date = $(el).find("th time").attr("datetime");
    const btc = $(el).find("td").first().text().trim();
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error("Invalid recent ETF date");
    return { date, total: amount(btc) };
  }).get();
  if (!rows.length || new Set(rows.map((row) => row.date)).size !== rows.length || rows.some((row, i) => i && row.date >= rows[i - 1].date)) throw new Error("Invalid recent ETF history order");
  return rows;
}

export function mergeHistory(history, recent) {
  const baseline = new Map(history.map((row) => [row.date, row.total]));
  const overlaps = recent.filter((row) => baseline.has(row.date));
  // Older sessions can be revised by either publisher; verify the latest
  // seven shared sessions before accepting a newly published day.
  if (overlaps.length < 3 || overlaps.slice(0, 7).some((row) => Math.abs(row.total - baseline.get(row.date)) > 0.15)) throw new Error("Recent ETF history disagrees with established history");
  const newRows = recent.filter((row) => !baseline.has(row.date));
  if (newRows.some((row) => row.date <= history[0].date)) throw new Error("Recent ETF history has gaps");
  return [...newRows, ...history];
}

export function buildEtfData(fundRows, history, now = new Date(), secondaryUrl = HISTORY_URL) {
  if (fundRows.some((row, i) => i && row.date >= fundRows[i - 1].date)) throw new Error("ETF fund rows are not newest first");
  const historyIndex = history.findIndex((row) => fundRows.some((fund) => fund.date === row.date));
  if (historyIndex < 0) throw new Error("No finalized ETF session common to both sources");
  const latest = fundRows.find((row) => row.date === history[historyIndex].date);
  if (Math.abs(latest.total - history[historyIndex].total) > 0.15) throw new Error("ETF providers disagree on latest finalized session");
  const ageDays = (Date.parse(now.toISOString().slice(0, 10) + "T00:00:00Z") - Date.parse(latest.date + "T00:00:00Z")) / 86400000;
  if (ageDays < 0 || ageDays > 4) throw new Error("ETF session is stale: " + latest.date);
  const verifiedHistory = history.slice(historyIndex);
  const rollup = (count) => verifiedHistory.length < count ? "N/A" : money(Math.round(verifiedHistory.slice(0, count).reduce((sum, row) => sum + row.total, 0) * 10) / 10);
  const direction = Math.sign(latest.total);
  let streak = 0;
  for (const row of verifiedHistory) {
    if (Math.sign(row.total) !== direction || direction === 0) break;
    streak++;
  }
  const others = TICKERS.filter((ticker) => !DISPLAY_TICKERS.includes(ticker)).reduce((sum, ticker) => sum + latest.funds[ticker], 0);
  const issuers = { IBIT: "BlackRock", FBTC: "Fidelity", TBIT: "21Shares", BITB: "Bitwise", GBTC: "Grayscale" };
  const funds = DISPLAY_TICKERS.map((ticker) => ({ ticker, issuer: issuers[ticker], dailyFlow: money(latest.funds[ticker]), totalAum: "N/A", status: signal(latest.funds[ticker]) }));
  funds.push({ ticker: "Others", issuer: "其他發行商", dailyFlow: money(others), totalAum: "N/A", status: signal(others) });
  return {
    lastUpdated: latest.date,
    source: "Farside-derived fund table (Hold My Bitcoin), cross-checked with " + (secondaryUrl === RECENT_URL ? "Finora and Market Mood history" : "Market Mood history"),
    sourceUrl: FUNDS_URL,
    secondarySourceUrl: secondaryUrl,
    status: signal(latest.total),
    totalDailyNetFlow: money(latest.total),
    sevenDayNetFlow: rollup(7),
    thirtyDayNetFlow: rollup(30),
    streak: direction === 0 ? "無連續方向" : streak + "個交易日連續淨" + (direction > 0 ? "流入" : "流出"),
    interpretation: latest.date + " 最近一個已核實美國交易日的ETF淨流量為" + money(latest.total) + "。資金流可修訂，並非即時行情或投資建議。",
    funds
  };
}

function unavailable(previous, reason) {
  return {
    ...previous,
    lastUpdated: "Not verified",
    source: "ETF data unavailable: " + reason,
    sourceUrl: FUNDS_URL,
    secondarySourceUrl: HISTORY_URL,
    status: "Unavailable",
    totalDailyNetFlow: "N/A",
    sevenDayNetFlow: "N/A",
    thirtyDayNetFlow: "N/A",
    streak: "N/A",
    interpretation: "ETF資金流暫無可核實的完整交易日資料，本站不提供當日資金流判斷。",
    funds: previous.funds.map((fund) => ({ ...fund, dailyFlow: "N/A", totalAum: "N/A", status: "Unavailable" }))
  };
}

async function fetchHtml(url) {
  const response = await fetch(url, { headers: { "User-Agent": "InsightWealth ETF data updater (https://insightwealth.live)", Accept: "text/html" }, signal: AbortSignal.timeout(20000) });
  if (!response.ok) throw new Error(new URL(url).hostname + " returned HTTP " + response.status);
  return response.text();
}

async function main() {
  const previous = JSON.parse(await readFile(FILE, "utf8"));
  let data;
  try {
    const [fundHtml, historyHtml, recentHtml] = await Promise.all([fetchHtml(FUNDS_URL), fetchHtml(HISTORY_URL), fetchHtml(RECENT_URL).catch(() => null)]);
    const funds = parseFunds(fundHtml);
    const history = parseHistory(historyHtml);
    let secondaryUrl = HISTORY_URL;
    let verifiedHistory = history;
    if (recentHtml) {
      try {
        verifiedHistory = mergeHistory(history, parseRecentHistory(recentHtml));
        if (verifiedHistory[0].date > history[0].date) secondaryUrl = RECENT_URL;
      } catch (error) {
        console.warn("Recent ETF source unavailable: " + (error instanceof Error ? error.message : "unknown error"));
      }
    }
    data = buildEtfData(funds, verifiedHistory, new Date(), secondaryUrl);
    console.log("Verified ETF session " + data.lastUpdated + ": " + data.totalDailyNetFlow);
  } catch (error) {
    data = unavailable(previous, error instanceof Error ? error.message : "unknown error");
    console.warn(data.source);
  }
  await writeFile(FILE, JSON.stringify(data, null, 2) + "\n", "utf8");
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
