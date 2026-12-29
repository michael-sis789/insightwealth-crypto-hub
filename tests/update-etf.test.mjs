import test from "node:test";
import assert from "node:assert/strict";
import { buildEtfData, mergeHistory, parseFunds, parseHistory, parseRecentHistory } from "../scripts/update-etf.mjs";

const tickers = ["IBIT", "FBTC", "BITB", "TBIT", "BTCO", "EZBC", "BRRR", "HODL", "BTCW", "MSBT", "GBTC", "BTC"];
const dates = Array.from({ length: 30 }, (_, i) => new Date(Date.UTC(2026, 11, 10 - i)).toISOString().slice(0, 10));
const dateText = (date) => new Date(date + "T00:00:00Z").toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const fundRow = (first = "40.8") => "<tr><td>10 Dec 2026</td>" + [first, "-41.2", "-8.7", "0", "0", "5.5", "4.7", "-3.7", "0.8", "-7.7", "-31.3", "0"].map((v) => "<td>" + v + "</td>").join("") + "<td>-40.8</td></tr>";
const fundHtml = (first) => "<table><thead><tr>" + ["Date", ...tickers, "Total"].map((v) => "<th>" + v + "</th>").join("") + "</tr></thead><tbody>" + fundRow(first) + "</tbody></table>";
const historyHtml = "<table><thead><tr><th>Date</th><th>Net flow</th></tr></thead><tbody>" + dates.map((date, i) => "<tr><td>" + dateText(date) + "</td><td>" + (i ? "0.0" : "−$40.8M") + "</td></tr>").join("") + "</tbody></table>";

test("accepts a reconciled, finalized session and computes trading-session totals", () => {
  const data = buildEtfData(parseFunds(fundHtml()), parseHistory(historyHtml), new Date("2026-12-11T00:00:00Z"));
  assert.equal(data.lastUpdated, "2026-12-10");
  assert.equal(data.totalDailyNetFlow, "-$40.8M");
  assert.equal(data.sevenDayNetFlow, "-$40.8M");
  assert.equal(data.funds.find((f) => f.ticker === "IBIT").dailyFlow, "+$40.8M");
  assert.equal(data.funds.find((f) => f.ticker === "Others").dailyFlow, "-$0.4M");
});

test("skips a preliminary session and rejects totals that do not reconcile", () => {
  const preliminary = "<tr><td>11 Dec 2026</td>" + tickers.map(() => "<td>–</td>").join("") + "<td>0.0</td></tr>";
  const rows = parseFunds(fundHtml().replace("<tbody>", "<tbody>" + preliminary));
  assert.equal(rows[0].date, "2026-12-10");
  assert.equal(rows.length, 1);
  assert.throws(() => parseFunds(fundHtml("41.9")), /total mismatch/);
  assert.throws(() => parseFunds(fundHtml().replace("<td>5.5</td>", "<td>unknown</td>")), /invalid ETF amount/);
});

test("rejects provider disagreement and stale sessions", () => {
  const funds = parseFunds(fundHtml());
  const history = parseHistory(historyHtml);
  assert.throws(() => buildEtfData(funds, [{ ...history[0], total: -40.0 }, ...history.slice(1)], new Date("2026-12-11T00:00:00Z")), /disagree/);
  assert.throws(() => buildEtfData(funds, history, new Date("2026-12-16T00:00:00Z")), /stale/);
});

test("uses a newer session only when the recent source agrees with established history", () => {
  const history = parseHistory(historyHtml);
  const recentHtml = '<table><thead><tr><th>Trading day</th><th>Bitcoin ETFs</th><th>Ethereum ETFs</th></tr></thead><tbody><tr><th><time datetime="2026-12-11">11 Dec 2026</time></th><td>+12.3M</td><td>0.0M</td></tr><tr><th><time datetime="2026-12-10">10 Dec 2026</time></th><td>−40.8M</td><td>0.0M</td></tr><tr><th><time datetime="2026-12-09">9 Dec 2026</time></th><td>0.0M</td><td>0.0M</td></tr><tr><th><time datetime="2026-12-08">8 Dec 2026</time></th><td>0.0M</td><td>0.0M</td></tr></tbody></table>';
  const merged = mergeHistory(history, parseRecentHistory(recentHtml));
  assert.deepEqual(merged[0], { date: "2026-12-11", total: 12.3 });
  assert.equal(merged.length, history.length + 1);
  assert.throws(() => mergeHistory(history, parseRecentHistory(recentHtml.replace("−40.8M", "−41.8M"))), /disagrees/);
});
