(function () {
  "use strict";
  const API = "https://step-invoice-api.stepkobetsu.workers.dev";
  const $ = selector => document.querySelector(selector);
  const fmtYen = amount => `${Number(amount || 0).toLocaleString("ja-JP")}円`;
  const esc = value => String(value ?? "").replace(/[&<>"']/g, char => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const dateLocal = value => String(value || "").replaceAll("/", "-").slice(0, 10);
  const statusText = { "0": "未設定", "1": "未入金", "2": "入金済み", "未設定": "未設定", "未入金": "未入金", "入金済": "入金済み", "入金済み": "入金済み" };
  let parsed = null;
  let records = [];
  let writeScope = false;
  let dueDateTouched = false;
  const liveUrls = [];

  function sessionToken() {
    try { return String(JSON.parse(localStorage.getItem("stepStaffAppAuth") || "{}").systemPortalSessionToken || ""); }
    catch (_) { return ""; }
  }

  async function worker(path, { method = "GET", body } = {}) {
    const token = sessionToken();
    if (!token) throw new Error("スタッフログインが必要です。");
    const response = await fetch(`${API}${path}`, {
      method,
      headers: { Authorization: `Bearer ${token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
      cache: "no-store",
    });
    let result;
    try { result = await response.json(); } catch (_) { result = null; }
    if (!response.ok || result?.ok !== true) throw new Error(String(result?.error || `HTTP ${response.status}`));
    return result.data;
  }

  async function appsScript(action, payload) {
    return worker("/api/app/apps-script", { method: "POST", body: { action, payload } });
  }

  function notice(element, message, kind = "info") {
    element.className = `notice ${kind}`;
    element.textContent = message;
  }

  function householdKey(student) {
    const postal = String(student.postal || "").normalize("NFKC").replace(/\D/g, "");
    const address = [student.addressU, student.addressV, student.addressW].map(part => String(part || "").normalize("NFKC").replace(/[\s　]/g, "")).join("");
    return postal && address ? `${postal}|${address}` : `student:${student.studentCode}`;
  }

  function groups() {
    const byAddress = new Map();
    for (const row of records) {
      if (!row.householdKey) continue;
      if (!byAddress.has(row.householdKey)) byAddress.set(row.householdKey, []);
      byAddress.get(row.householdKey).push(row);
    }
    return [...byAddress.values()];
  }

  function renderRows() {
    const body = $("#results");
    if (!parsed) {
      body.innerHTML = '<tr><td colspan="7" class="empty">TXTを選択してください。</td></tr>';
      $("#createPdf").disabled = true;
      $("#summary").textContent = "TXTを読み込むと対象者を表示します。";
      return;
    }
    body.innerHTML = records.map(row => {
      const address = row.student ? `${row.student.postal || ""} ${row.student.addressU || ""}${row.student.addressV || ""}${row.student.addressW || ""}` : "マスタ未照合";
      const billing = row.billing;
      const mismatch = billing && Number(row.debitAmount) !== Number(billing.amount);
      const difference = mismatch ? `${Number(row.debitAmount) - Number(billing.amount) > 0 ? "+" : ""}${(Number(row.debitAmount) - Number(billing.amount)).toLocaleString("ja-JP")}円` : billing ? "一致" : row.error || "照合中";
      return `<tr><td>${esc(row.studentCode)}</td><td><strong>${esc(row.student?.name || row.error || "照合中")}</strong><small>${esc(address)}</small></td><td>${esc(row.reason)}</td><td>${fmtYen(row.debitAmount)}</td><td>${esc(billing?.invoiceNumber || "")}</td><td>${billing ? fmtYen(billing.amount) : ""}</td><td class="${mismatch ? "mismatch" : billing ? "match" : "mismatch"}">${esc(difference)}</td></tr>`;
    }).join("") || '<tr><td colspan="7" class="empty">引落不能の明細はありません。</td></tr>';
    const grouped = groups();
    const invoiceTotal = records.reduce((sum, row) => sum + Number(row.billing?.amount || 0), 0);
    const debitTotal = records.reduce((sum, row) => sum + Number(row.debitAmount || 0), 0);
    const mismatchCount = records.filter(row => row.billing && Number(row.debitAmount) !== Number(row.billing.amount)).length;
    $("#summary").textContent = `${parsed.subjectMonth || $("#subjectMonth").value || "対象月未設定"}／引落不能 ${records.length}件・${grouped.length}世帯／TXT合計 ${fmtYen(debitTotal)}・請求書合計 ${fmtYen(invoiceTotal)}${mismatchCount ? `／金額差異 ${mismatchCount}件` : ""}`;
    const ready = records.length > 0 && records.every(row => row.student && row.billing?.id && row.billing.pdfAvailable) && $("#dueDate").value;
    $("#createPdf").disabled = !ready;
  }

  async function loadMatches() {
    const subjectMonth = $("#subjectMonth").value;
    records = parsed.failures.map(failure => ({ ...failure, debitAmount: Number(failure.amount), student: null, billing: null, error: "" }));
    renderRows();
    for (const row of records) {
      try {
        notice($("#parseStatus"), `${row.studentCode}の生徒マスタと${subjectMonth}分の請求書を照合しています…`);
        const student = await appsScript("findStudentForDebitNotice", { studentCode: row.studentCode });
        if (!student?.name || !student?.postal || !student?.addressU) throw new Error("生徒マスタの氏名・住所を照合できません。");
        row.student = student;
        row.householdKey = householdKey(student);
        const query = new URLSearchParams({ name: student.name, month: subjectMonth });
        const billing = await worker(`/api/app/mfc/billings/by-partner-month?${query}`);
        row.billing = billing;
      } catch (error) {
        row.error = error.message;
      }
      renderRows();
    }
    const errors = records.filter(row => !row.billing).length;
    const mismatches = records.filter(row => row.billing && Number(row.debitAmount) !== Number(row.billing.amount)).length;
    if (errors) notice($("#parseStatus"), `自動照合が${errors}件未完了です。氏名・対象月・請求書の登録を確認してください。`, "warning");
    else if (mismatches) notice($("#parseStatus"), `照合完了。金額差異が${mismatches}件あります。案内額は請求書金額を使い、差を確認できるよう表示しています。`, "warning");
    else notice($("#parseStatus"), `照合完了。${records.length}件の請求書を確認しました。`, "success");
  }

  async function refreshMfcStatus() {
    const badge = $("#staffStatus");
    try {
      const data = await worker("/api/app/mfc/status");
      if (!data.configured) throw new Error("OAuthサーバー設定が未完了です。");
      if (!data.connected) {
        writeScope = false;
        ["#mfcUpdate", "#mfcPaymentUpdate"].forEach(selector => { const button = $(selector); if (button) button.disabled = true; });
        badge.textContent = "スタッフ接続済み";
        notice($("#mfcStatus"), "マネーフォワード未接続です。管理者がOAuth接続を行ってください。", "warning");
        return;
      }
      writeScope = data.writeScope === true;
      const scopes = `${data.readScope ? "閲覧可" : "閲覧権限なし"}・${writeScope ? "更新可" : "更新権限なし"}`;
      notice($("#mfcStatus"), `API接続済み（${scopes}）。${writeScope ? "更新は管理者の確認後に実行します。" : "更新機能は更新権限の認可後に利用できます。"}`, writeScope ? "success" : "warning");
      badge.textContent = `スタッフ接続済み／MF ${scopes}`;
      ["#mfcUpdate", "#mfcPaymentUpdate"].forEach(selector => { const button = $(selector); if (button) button.disabled = !writeScope; });
    } catch (error) {
      badge.textContent = "スタッフ認証が必要です";
      notice($("#mfcStatus"), `API状態：${error.message}`, "warning");
    }
  }

  async function startOAuth() {
    const popup = window.open("about:blank", "stepMfcOAuth", "popup,width=760,height=820");
    try {
      const data = await worker("/api/app/mfc/oauth/start", { method: "POST", body: {} });
      if (!popup) throw new Error("ポップアップを許可してください。");
      popup.location = data.authorizationUrl;
    } catch (error) {
      popup?.close();
      notice($("#mfcStatus"), `OAuthを開始できません：${error.message}`, "error");
    }
  }

  async function createPdfBundle() {
    if (!window.PDFLib?.PDFDocument || !window.StepDebitPdfBundle) throw new Error("PDF結合ライブラリを読み込めません。");
    const subjectMonth = $("#subjectMonth").value;
    const dueDate = $("#dueDate").value;
    const debitDate = $("#debitDate").value;
    const families = groups();
    if (!families.length || records.some(row => !row.billing)) throw new Error("生徒マスタと請求書の照合が終わっていません。");
    const jobs = families.map(members => ({
      studentNumber: members[0].studentCode,
      sheetId: members.length > 1 ? 1818545488 : 674561266,
      amount: members.reduce((sum, row) => sum + Number(row.billing.amount), 0),
      householdSize: members.length,
    }));
    $("#createPdf").disabled = true;
    notice($("#pdfStatus"), "既存シートの一時コピーから振込案内を出力しています…");
    $("#downloads").hidden = true;
    for (const url of liveUrls.splice(0)) URL.revokeObjectURL(url);
    try {
      const notices = await appsScript("createDebitNoticePdfs", { subjectMonth, dueDate, debitDate, jobs });
      if (notices.sourceSpreadsheetUnchanged !== true || notices.files?.length !== families.length) throw new Error("案内PDFの出力結果を確認できません。");
      const noticeByStudent = new Map(notices.files.map(file => [file.studentNumber, file]));
      const familySources = [];
      for (let index = 0; index < families.length; index += 1) {
        const members = families[index];
        const sourceNotice = noticeByStudent.get(members[0].studentCode);
        if (!sourceNotice?.pdfBase64) throw new Error(`世帯${index + 1}の振込案内がありません。`);
        const familyFiles = [Uint8Array.from(atob(sourceNotice.pdfBase64), character => character.charCodeAt(0))];
        for (const row of members) {
          notice($("#pdfStatus"), `請求書 ${row.billing.invoiceNumber} の原本PDFを取得しています…`);
          const response = await fetch(`${API}/api/app/mfc/billings/${encodeURIComponent(row.billing.id)}/pdf`, { method: "POST", headers: { Authorization: `Bearer ${sessionToken()}` }, cache: "no-store" });
          if (!response.ok) throw new Error(`請求書 ${row.billing.invoiceNumber} PDF取得失敗（HTTP ${response.status}）`);
          const blob = await response.blob();
          if (blob.type !== "application/pdf") throw new Error(`請求書 ${row.billing.invoiceNumber} の応答がPDFではありません。`);
          familyFiles.push(await blob.arrayBuffer());
        }
        familySources.push(familyFiles);
      }
      const { familyPdfs, combinedBytes, totalPages } = await window.StepDebitPdfBundle.merge(familySources);
      const downloads = $("#downloads");
      for (let index = 0; index < familyPdfs.length; index += 1) addDownload(downloads, `${subjectMonth.replace("-", "")}_世帯${index + 1}.pdf`, familyPdfs[index], `世帯${index + 1} PDF`);
      addDownload(downloads, `${subjectMonth.replace("-", "")}_引落不能_振込案内.pdf`, combinedBytes, `全世帯PDF（${totalPages}ページ）`);
      downloads.hidden = false;
      const mismatches = records.filter(row => Number(row.debitAmount) !== Number(row.billing.amount)).length;
      notice($("#pdfStatus"), `${totalPages}ページ、${families.length}世帯のPDFを作成しました。請求書は読み取りのみで、変更していません。${mismatches ? ` 金額差異は${mismatches}件あり、案内額には請求書金額を使っています。` : ""}`, mismatches ? "warning" : "success");
    } finally {
      renderRows();
    }
  }

  function addDownload(container, filename, bytes, label) {
    const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
    liveUrls.push(url);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    link.textContent = label;
    container.appendChild(link);
  }

  async function searchInvoiceNumber() {
    const number = $("#mfcNumber").value.trim();
    if (!/^\d{1,30}$/.test(number)) return notice($("#mfcStatus"), "請求書番号を入力してください。", "warning");
    try {
      const invoice = await worker(`/api/app/mfc/billings/by-number?number=${encodeURIComponent(number)}`);
      $("#mfcEditor").hidden = false;
      $("#mfcInfo").innerHTML = [["請求書番号", invoice.invoiceNumber], ["取引先", invoice.partnerName], ["請求金額", fmtYen(invoice.amount)], ["入金状態", statusText[invoice.paymentStatus] || invoice.paymentStatus], ["支払期限", invoice.dueDate]].map(([name, value]) => `<div class="fact"><strong>${esc(value || "")}</strong><span>${esc(name)}</span></div>`).join("");
      $("#mfcDue").value = dateLocal(invoice.dueDate);
      $("#mfcTransfer").value = invoice.transferInfo || "";
      $("#mfcPayment").value = ({ "未設定": "0", "未入金": "1", "入金済み": "2" })[invoice.paymentStatus] || "0";
      $("#mfcEditor").dataset.billingId = invoice.id;
      $("#mfcEditor").dataset.invoiceNumber = invoice.invoiceNumber;
      $("#mfcEditor").dataset.dueDate = dateLocal(invoice.dueDate);
      $("#mfcEditor").dataset.transferInfo = invoice.transferInfo || "";
      $("#mfcEditor").dataset.paymentStatus = $("#mfcPayment").value;
    } catch (error) { notice($("#mfcStatus"), `請求書を読み込めません：${error.message}`, "warning"); }
  }

  async function saveInvoiceFields(event) {
    event.preventDefault();
    const editor = $("#mfcEditor");
    if (!writeScope || !editor.dataset.billingId) return;
    const changes = {};
    if ($("#mfcDue").value !== editor.dataset.dueDate) changes.dueDate = $("#mfcDue").value;
    if ($("#mfcTransfer").value !== editor.dataset.transferInfo) changes.transferInfo = $("#mfcTransfer").value;
    if (!Object.keys(changes).length) return notice($("#mfcStatus"), "変更項目はありません。", "info");
    const lines = Object.entries(changes).map(([key, value]) => `${key === "dueDate" ? "支払期限" : "振込先・支払条件"}: ${value}`).join("\n");
    if (!confirm(`請求書 ${editor.dataset.invoiceNumber} を更新します。\n${lines}\n\nマネーフォワードの請求書を変更します。`)) return;
    try {
      await worker(`/api/app/mfc/billings/${encodeURIComponent(editor.dataset.billingId)}/update`, { method: "POST", body: { confirmed: true, expected: { dueDate: editor.dataset.dueDate, transferInfo: editor.dataset.transferInfo }, changes } });
      notice($("#mfcStatus"), "請求書を更新しました。", "success");
      await searchInvoiceNumber();
    } catch (error) { notice($("#mfcStatus"), `更新できません：${error.message}`, "error"); }
  }

  async function savePaymentStatus(event) {
    event.preventDefault();
    const editor = $("#mfcEditor");
    const next = $("#mfcPayment").value;
    if (!writeScope || !editor.dataset.billingId || next === editor.dataset.paymentStatus) return;
    const labels = { "0": "未設定", "1": "未入金", "2": "入金済み" };
    if (!confirm(`請求書 ${editor.dataset.invoiceNumber} の入金状態を ${labels[editor.dataset.paymentStatus]} から ${labels[next]} に変更します。\nマネーフォワードの請求書を更新します。`)) return;
    try {
      await worker(`/api/app/mfc/billings/${encodeURIComponent(editor.dataset.billingId)}/payment-status`, { method: "POST", body: { confirmed: true, expectedPaymentStatus: editor.dataset.paymentStatus, paymentStatus: next } });
      notice($("#mfcStatus"), "入金ステータスを更新しました。", "success");
      await searchInvoiceNumber();
    } catch (error) { notice($("#mfcStatus"), `更新できません：${error.message}`, "error"); }
  }

  $("#resultFile").addEventListener("change", async event => {
    const file = event.currentTarget.files?.[0];
    if (!file) return;
    parsed = null; records = []; renderRows(); $("#fileLabel").textContent = file.name;
    notice($("#parseStatus"), "端末内でTXTを解析しています…");
    try {
      parsed = await window.StepDebitResult.readFile(file);
      if (parsed.subjectMonth) $("#subjectMonth").value = parsed.subjectMonth;
      if (parsed.debitDate) $("#debitDate").value = parsed.debitDate;
      if (parsed.subjectMonth && !dueDateTouched) $("#dueDate").value = `${parsed.subjectMonth}-12`;
      notice($("#parseStatus"), `${parsed.totalCount}件の明細から引落不能${parsed.failures.length}件を抽出しました。TXT本体はアップロードしていません。`);
      await loadMatches();
    } catch (error) {
      parsed = null; records = [];
      notice($("#parseStatus"), `TXTを処理できません：${error.message}`, "error");
      renderRows();
    }
  });
  $("#subjectMonth").addEventListener("change", () => {
    if (!dueDateTouched && $("#subjectMonth").value) $("#dueDate").value = `${$("#subjectMonth").value}-12`;
    if (parsed?.failures?.length) void loadMatches();
  });
  $("#dueDate").addEventListener("input", () => { dueDateTouched = true; renderRows(); });
  $("#createPdf").addEventListener("click", () => createPdfBundle().catch(error => notice($("#pdfStatus"), `PDFを作成できません：${error.message}`, "error")));
  $("#clearButton").addEventListener("click", () => {
    parsed = null; records = []; dueDateTouched = false; $("#resultFile").value = ""; $("#fileLabel").textContent = "TXTファイルを選択"; $("#downloads").replaceChildren(); $("#downloads").hidden = true;
    notice($("#parseStatus"), "TXTを選択してください。"); notice($("#pdfStatus"), "PDFは未作成です。"); renderRows();
  });
  $("#mfcSearch").addEventListener("click", searchInvoiceNumber);
  $("#mfcConnect").addEventListener("click", startOAuth);
  $("#mfcRefresh").addEventListener("click", refreshMfcStatus);
  window.addEventListener("focus", () => { void refreshMfcStatus(); });
  $("#mfcUpdateForm").addEventListener("submit", saveInvoiceFields);
  $("#mfcPaymentForm").addEventListener("submit", savePaymentStatus);
  void refreshMfcStatus();
})();
