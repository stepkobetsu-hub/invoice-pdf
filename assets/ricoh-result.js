(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.StepDebitResult = api;
})(typeof window !== "undefined" ? window : globalThis, function () {
  "use strict";

  const FAILURE_LABELS = {
    "1": "資金不足", "2": "取引なし", "3": "預金者都合による振替停止",
    "4": "口座振替依頼書なし", "8": "委託者都合による振替停止", "9": "その他"
  };
  const STUDENT_HEADERS = ["生徒番号", "顧客番号", "顧客コード", "会員番号", "clientnumber", "customernumber"];
  const RESULT_HEADERS = ["振替結果コード", "振替結果", "結果コード", "引落結果", "引落結果コード", "status", "resultcode"];
  const AMOUNT_HEADERS = ["引落金額", "請求金額", "金額", "amount"];
  const DATE_HEADERS = ["引落年月日", "引落日", "口座振替日", "振替日", "date"];
  const normalize = value => String(value ?? "").normalize("NFKC").trim().replace(/[\s_\-]/g, "").toLowerCase();

  function parseDelimited(text, delimiter) {
    const rows = [];
    let row = [], cell = "", quoted = false;
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];
      if (quoted) {
        if (ch === '"' && text[i + 1] === '"') { cell += '"'; i += 1; }
        else if (ch === '"') quoted = false;
        else cell += ch;
      } else if (ch === '"') quoted = true;
      else if (ch === delimiter) { row.push(cell); cell = ""; }
      else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && text[i + 1] === "\n") i += 1;
        row.push(cell); cell = "";
        if (row.some(value => value.trim() !== "")) rows.push(row);
        row = [];
      } else cell += ch;
    }
    if (quoted) throw new Error("引用符が閉じていない行があります。");
    if (cell || row.length) { row.push(cell); if (row.some(value => value.trim() !== "")) rows.push(row); }
    return rows;
  }

  function pickHeader(headers, choices) {
    const normalized = headers.map(normalize);
    const index = normalized.findIndex(header => choices.some(choice => header === normalize(choice)));
    return index;
  }

  function resultFor(studentCode, amount, code, lineNumber) {
    const resultCode = normalize(code);
    const statusText = String(code || "").trim();
    if (!String(studentCode || "").trim()) throw new Error(`${lineNumber}行目の生徒番号/顧客番号が空欄です。`);
    if (/^0+$/.test(resultCode) || /成功|正常|振替済|引落済/.test(statusText)) return null;
    if (!/^\d$/.test(resultCode) && !/不能|失敗|未振替|エラー/.test(statusText)) throw new Error(`${lineNumber}行目の振替結果を判別できません。`);
    const reason = FAILURE_LABELS[resultCode] || statusText || `振替結果コード ${resultCode}`;
    return {
      studentCode: String(studentCode || "").trim().replace(/^0+(?=\d)/, ""),
      amount: Number(String(amount || "0").replace(/[^\d-]/g, "")) || 0,
      resultCode,
      reason,
      lineNumber
    };
  }

  function parseDelimitedResult(text) {
    const delimiter = text.split(/\r?\n/, 1)[0].includes("\t") ? "\t" : ",";
    const rows = parseDelimited(text.replace(/^\uFEFF/, ""), delimiter);
    if (rows.length < 2) throw new Error("見出し行と明細行があるTXT/CSVではありません。");
    const [headers, ...records] = rows;
    const studentIndex = pickHeader(headers, STUDENT_HEADERS);
    const resultIndex = pickHeader(headers, RESULT_HEADERS);
    const amountIndex = pickHeader(headers, AMOUNT_HEADERS);
    const dateIndex = pickHeader(headers, DATE_HEADERS);
    if (studentIndex < 0 || resultIndex < 0) throw new Error("顧客番号と振替結果コードの列を特定できません。");
    const failures = [];
    records.forEach((record, index) => {
      const failure = resultFor(record[studentIndex], amountIndex < 0 ? "0" : record[amountIndex], record[resultIndex], index + 2);
      if (failure) failures.push(failure);
    });
    const dates = dateIndex < 0 ? [] : [...new Set(records.map(record => String(record[dateIndex] || "").trim()).filter(Boolean))];
    const debitDate = dates.length === 1 ? normalizeDate(dates[0]) : "";
    const subjectMonth = debitDate ? monthAfter(debitDate) : "";
    return { format: delimiter === "\t" ? "TSV" : "CSV/TXT", totalCount: records.length, failures, debitDate, subjectMonth };
  }

  function splitByteLines(bytes) {
    const lines = [];
    let start = 0;
    for (let i = 0; i <= bytes.length; i += 1) {
      if (i !== bytes.length && bytes[i] !== 10) continue;
      let end = i;
      if (end > start && bytes[end - 1] === 13) end -= 1;
      if (end > start) lines.push(bytes.slice(start, end));
      start = i + 1;
    }
    return lines;
  }

  function parseZenginBytes(bytes) {
    const records = [];
    const decoder = new TextDecoder("shift_jis");
    const sourceLines = splitByteLines(bytes);
    for (const line of sourceLines) {
      if (line.length !== 120) throw new Error("全銀協規定形式の120バイト固定長ではありません。");
      const type = String.fromCharCode(line[0]);
      if (type === "2") records.push(line);
      else if (!["1", "8", "9"].includes(type)) throw new Error("全銀協形式ではないレコード種別です。");
    }
    if (!records.length) throw new Error("全銀協形式の明細レコードが見つかりません。");
    const failures = [];
    records.forEach((line, index) => {
      const customerCode = decoder.decode(line.slice(57, 77)).trim();
      const amount = new TextDecoder("ascii").decode(line.slice(46, 56)).trim();
      const code = String.fromCharCode(line[77]).trim();
      const failure = resultFor(customerCode, amount, code, index + 1);
      if (failure) failures.push(failure);
    });
    return { format: "全銀協規定形式（120バイト）", totalCount: records.length, failures };
  }

  function parseText(text) {
    const clean = String(text || "").replace(/^\uFEFF/, "");
    if (!clean.trim()) throw new Error("ファイルが空です。");
    return parseDelimitedResult(clean);
  }

  function normalizeDate(value) {
    const match = String(value || "").normalize("NFKC").match(/^(\d{4})(\d{2})(\d{2})$/);
    if (match) return `${match[1]}-${match[2]}-${match[3]}`;
    const date = String(value || "").normalize("NFKC").match(/^(\d{4})[/-](\d{1,2})[/-](\d{1,2})$/);
    return date ? `${date[1]}-${date[2].padStart(2, "0")}-${date[3].padStart(2, "0")}` : "";
  }

  function monthAfter(date) {
    const match = String(date || "").match(/^(\d{4})-(\d{2})-\d{2}$/);
    if (!match) return "";
    const debit = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, 1));
    debit.setUTCMonth(debit.getUTCMonth() + 1);
    return `${debit.getUTCFullYear()}-${String(debit.getUTCMonth() + 1).padStart(2, "0")}`;
  }

  async function readFile(file) {
    const buffer = await file.arrayBuffer();
    const bytes = new Uint8Array(buffer);
    const byteLines = splitByteLines(bytes);
    if (byteLines.length && byteLines.every(line => line.length === 120) && ["1", "2", "8", "9"].includes(String.fromCharCode(byteLines[0][0]))) {
      return parseZenginBytes(bytes);
    }
    let text;
    try { text = new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch (_) { text = new TextDecoder("shift_jis").decode(bytes); }
    return parseText(text);
  }

  return { parseText, parseDelimited, readFile, parseZenginBytes, normalizeDate, monthAfter };
});
