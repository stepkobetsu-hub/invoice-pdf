const AUTH_URL = "https://api.biz.moneyforward.com/authorize";
const TOKEN_URL = "https://api.biz.moneyforward.com/token";
const API_ORIGIN = "https://invoice.moneyforward.com";
const REQUIRED_SCOPES = ["mfc/invoice/data.read", "mfc/invoice/data.write"];
const TOKEN_ROW_ID = "invoice";

let encryptionKeyRaw = "";
let encryptionKeyPromise = null;

function b64url(bytes) {
  let binary = "";
  for (const value of bytes) binary += String.fromCharCode(value);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

function decodeBase64(value) {
  const input = String(value || "").replace(/-/g, "+").replace(/_/g, "/");
  return Uint8Array.from(atob(input + "=".repeat((4 - input.length % 4) % 4)), ch => ch.charCodeAt(0));
}

async function sha256(value) {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2, "0")).join("");
}

function configured(env) {
  return Boolean(env.MFC_CLIENT_ID && env.MFC_CLIENT_SECRET && env.MFC_REDIRECT_URI && env.MFC_TOKEN_ENCRYPTION_KEY);
}

export function mfcOAuthStatus(env, tokenRow = null) {
  const scopes = String(tokenRow?.scope || "").split(/\s+/).filter(Boolean);
  return {
    configured: configured(env),
    connected: Boolean(tokenRow?.ciphertext),
    readScope: scopes.includes("mfc/invoice/data.read"),
    writeScope: scopes.includes("mfc/invoice/data.write"),
    accessTokenExpiresAt: tokenRow?.access_expires_at || null,
  };
}

export async function startMfcOAuth(env, actor) {
  if (!configured(env)) throw new Error("MFC_OAUTH_NOT_CONFIGURED");
  const state = b64url(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = b64url(crypto.getRandomValues(new Uint8Array(48)));
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier))));
  const expiresAt = new Date(Date.now() + 10 * 60 * 1000).toISOString();
  await env.DB.prepare("INSERT INTO mfc_oauth_states(state_hash,code_verifier,created_by,expires_at) VALUES(?1,?2,?3,?4)")
    .bind(await sha256(state), verifier, String(actor?.email || actor?.name || "staff").slice(0, 200), expiresAt).run();
  const url = new URL(AUTH_URL);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", env.MFC_CLIENT_ID);
  url.searchParams.set("redirect_uri", env.MFC_REDIRECT_URI);
  url.searchParams.set("scope", REQUIRED_SCOPES.join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", challenge);
  url.searchParams.set("code_challenge_method", "S256");
  return { authorizationUrl: url.toString(), scopes: REQUIRED_SCOPES };
}

export async function completeMfcOAuth(request, env) {
  if (!configured(env)) return oauthResultPage("連携設定が未完了です。管理者に連絡してください。", 503, env.APP_ORIGIN);
  const url = new URL(request.url);
  const issuer = url.searchParams.get("iss");
  if (issuer && issuer !== "https://api.biz.moneyforward.com") return oauthResultPage("認証元を確認できませんでした。アプリから認証をやり直してください。", 400, env.APP_ORIGIN);
  const code = url.searchParams.get("code") || "";
  const state = url.searchParams.get("state") || "";
  if (!code || !state || code.length > 2048 || state.length > 256) return oauthResultPage("認可結果を確認できませんでした。アプリから認証をやり直してください。", 400, env.APP_ORIGIN);
  const stateHash = await sha256(state);
  const stored = await env.DB.prepare("SELECT state_hash,code_verifier,expires_at FROM mfc_oauth_states WHERE state_hash=?1 AND expires_at>?2 LIMIT 1")
    .bind(stateHash, new Date().toISOString()).first();
  if (!stored) return oauthResultPage("認証リクエストの期限が切れています。アプリから認証をやり直してください。", 400, env.APP_ORIGIN);
  const consumed = await env.DB.prepare("DELETE FROM mfc_oauth_states WHERE state_hash=?1 AND expires_at>?2")
    .bind(stateHash, new Date().toISOString()).run();
  if (Number(consumed?.meta?.changes || 0) !== 1) return oauthResultPage("認証リクエストは既に使用されています。アプリから認証をやり直してください。", 400, env.APP_ORIGIN);

  const form = new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: env.MFC_REDIRECT_URI, code_verifier: stored.code_verifier });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${env.MFC_CLIENT_ID}:${env.MFC_CLIENT_SECRET}`)}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form,
  });
  let payload = null;
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok || !payload?.access_token || !payload?.refresh_token) return oauthResultPage("マネーフォワードのトークン取得に失敗しました。アプリ登録と認可を確認してください。", 502, env.APP_ORIGIN);
  const granted = String(payload.scope || REQUIRED_SCOPES.join(" "));
  const encrypted = await encryptTokenSet(env, {
    accessToken: payload.access_token,
    refreshToken: payload.refresh_token,
    expiresAt: Date.now() + Math.max(60, Number(payload.expires_in || 3600)) * 1000,
  });
  await env.DB.prepare(`INSERT INTO mfc_oauth_tokens(token_id,ciphertext,iv,scope,access_expires_at,updated_at)
    VALUES(?1,?2,?3,?4,?5,?6) ON CONFLICT(token_id) DO UPDATE SET ciphertext=excluded.ciphertext,iv=excluded.iv,scope=excluded.scope,access_expires_at=excluded.access_expires_at,updated_at=excluded.updated_at`)
    .bind(TOKEN_ROW_ID, encrypted.ciphertext, encrypted.iv, granted, new Date(Date.now() + Math.max(60, Number(payload.expires_in || 3600)) * 1000).toISOString(), new Date().toISOString()).run();
  const hasWrite = granted.split(/\s+/).includes("mfc/invoice/data.write");
  return oauthResultPage(hasWrite ? "マネーフォワード クラウド請求書APIへ接続しました。画面へ戻ってください。" : "接続しましたが、更新権限が付与されていません。読み取り機能のみ利用できます。", 200, env.APP_ORIGIN);
}

function oauthResultPage(message, status, appOrigin = "") {
  const safe = String(message).replace(/[&<>"']/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch]);
  let returnLink = "";
  try {
    const origin = new URL(appOrigin);
    if (origin.protocol === "https:" && origin.hostname === "stepkobetsu-hub.github.io") returnLink = `<p><a href="${origin.origin}/invoice-pdf/debit-failure/">STEP 引落不能・振込案内作成へ戻る</a></p>`;
  } catch (_) {}
  return new Response(`<!doctype html><html lang="ja"><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>請求書API接続</title><body><main><h1>請求書API</h1><p>${safe}</p>${returnLink}<p>認証コードやトークンは画面に表示しません。</p></main></body></html>`, {
    status,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer", "x-content-type-options": "nosniff", "content-security-policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'" },
  });
}

async function getEncryptionKey(env) {
  const raw = String(env.MFC_TOKEN_ENCRYPTION_KEY || "");
  if (!raw) throw new Error("MFC_TOKEN_ENCRYPTION_KEY_MISSING");
  if (raw !== encryptionKeyRaw) {
    const bytes = decodeBase64(raw);
    if (bytes.length !== 32) throw new Error("MFC_TOKEN_ENCRYPTION_KEY_INVALID");
    encryptionKeyRaw = raw;
    encryptionKeyPromise = crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
  }
  return encryptionKeyPromise;
}

async function encryptTokenSet(env, value) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await getEncryptionKey(env);
  const ciphertext = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(JSON.stringify(value)));
  return { iv: b64url(iv), ciphertext: b64url(new Uint8Array(ciphertext)) };
}

async function decryptTokenSet(env, row) {
  const key = await getEncryptionKey(env);
  const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: decodeBase64(row.iv) }, key, decodeBase64(row.ciphertext));
  return JSON.parse(new TextDecoder().decode(plaintext));
}

async function storedTokenRow(env) {
  return env.DB.prepare("SELECT ciphertext,iv,scope,access_expires_at,updated_at FROM mfc_oauth_tokens WHERE token_id=?1 LIMIT 1").bind(TOKEN_ROW_ID).first();
}

async function saveTokenSet(env, token, scope) {
  const encrypted = await encryptTokenSet(env, token);
  await env.DB.prepare(`UPDATE mfc_oauth_tokens SET ciphertext=?1,iv=?2,scope=?3,access_expires_at=?4,updated_at=?5 WHERE token_id=?6`)
    .bind(encrypted.ciphertext, encrypted.iv, scope, new Date(token.expiresAt).toISOString(), new Date().toISOString(), TOKEN_ROW_ID).run();
  return encrypted;
}

async function accessToken(env) {
  const row = await storedTokenRow(env);
  if (!row?.ciphertext) throw new Error("MFC_OAUTH_REQUIRED");
  const token = await decryptTokenSet(env, row);
  if (Number(token.expiresAt) > Date.now() + 120_000) return token.accessToken;
  const form = new URLSearchParams({ grant_type: "refresh_token", refresh_token: token.refreshToken });
  const response = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { authorization: `Basic ${btoa(`${env.MFC_CLIENT_ID}:${env.MFC_CLIENT_SECRET}`)}`, "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: form,
  });
  let payload = null;
  try { payload = await response.json(); } catch (_) {}
  if (!response.ok || !payload?.access_token || !payload?.refresh_token) {
    if (payload?.error === "invalid_grant") {
      const latest = await storedTokenRow(env);
      if (latest && latest.iv !== row.iv) {
        const rotated = await decryptTokenSet(env, latest);
        if (Number(rotated.expiresAt) > Date.now() + 30_000) return rotated.accessToken;
      }
    }
    throw new Error("MFC_TOKEN_REFRESH_FAILED");
  }
  const nextToken = { accessToken: payload.access_token, refreshToken: payload.refresh_token, expiresAt: Date.now() + Math.max(60, Number(payload.expires_in || 3600)) * 1000 };
  const next = await encryptTokenSet(env, nextToken);
  const update = await env.DB.prepare("UPDATE mfc_oauth_tokens SET ciphertext=?1,iv=?2,access_expires_at=?3,updated_at=?4 WHERE token_id=?5 AND iv=?6")
    .bind(next.ciphertext, next.iv, new Date(nextToken.expiresAt).toISOString(), new Date().toISOString(), TOKEN_ROW_ID, row.iv).run();
  if (Number(update?.meta?.changes || 0) === 1) return nextToken.accessToken;
  const latest = await storedTokenRow(env);
  if (latest && latest.iv !== row.iv) {
    const rotated = await decryptTokenSet(env, latest);
    if (Number(rotated.expiresAt) > Date.now() + 30_000) return rotated.accessToken;
  }
  throw new Error("MFC_TOKEN_REFRESH_RACE");
}

async function mfcRequest(env, path, { method = "GET", body } = {}) {
  const token = await accessToken(env);
  const response = await fetch(`${API_ORIGIN}/api/v3${path}`, {
    method,
    headers: { authorization: `Bearer ${token}`, accept: "application/json", ...(body ? { "content-type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const data = response.status === 204 ? null : await response.json().catch(() => null);
  if (!response.ok) {
    const error = new Error(response.status === 401 ? "MFC_API_UNAUTHORIZED" : response.status === 403 ? "MFC_API_SCOPE_OR_PERMISSION" : response.status === 404 ? "MFC_INVOICE_NOT_FOUND" : response.status === 429 ? "MFC_API_RATE_LIMIT" : "MFC_API_REQUEST_FAILED");
    error.status = response.status;
    throw error;
  }
  return { data, token };
}

export async function getMfcBillingByNumber(env, number) {
  const invoiceNumber = String(number || "").trim();
  if (!/^\d{1,30}$/.test(invoiceNumber)) throw new Error("INVALID_INVOICE_NUMBER");
  const found = [];
  let page = 1;
  let totalPages = 1;
  do {
    const query = new URLSearchParams({ document_number: invoiceNumber, per_page: "100", page: String(page) });
    const result = await mfcRequest(env, `/billings?${query.toString()}`);
    const records = Array.isArray(result.data?.data) ? result.data.data : [];
    found.push(...records.filter(item => String(item.billing_number || item.document_number || "").trim() === invoiceNumber));
    totalPages = Math.min(20, Number(result.data?.pagination?.total_pages || 1));
    page += 1;
  } while (page <= totalPages);
  if (found.length !== 1) throw new Error(found.length ? "MFC_INVOICE_NUMBER_AMBIGUOUS" : "MFC_INVOICE_NOT_FOUND");
  return found[0];
}

export async function getMfcBillingForPartnerMonth(env, partnerName, subjectMonth) {
  const name = String(partnerName || "").normalize("NFKC").trim();
  const month = String(subjectMonth || "");
  const match = month.match(/^(\d{4})-(0[1-9]|1[0-2])$/);
  if (!name || name.length > 120 || !match) throw new Error("INVALID_PARTNER_MONTH");
  const queryName = name.replace(/\s+/g, " ");
  const monthNumber = Number(match[2]);
  const monthTerms = [`${match[1]}年${monthNumber}月分`, `${monthNumber}月分`];
  const found = [];
  let page = 1;
  let totalPages = 1;
  do {
    const query = new URLSearchParams({ partner_name: queryName, per_page: "100", page: String(page) });
    const result = await mfcRequest(env, `/billings?${query.toString()}`);
    const records = Array.isArray(result.data?.data) ? result.data.data : [];
    found.push(...records.filter(item => {
      const samePartner = String(item.partner_name || "").normalize("NFKC").replace(/\s+/g, " ").trim() === queryName;
      const searchText = [item.title, item.document_name, item.memo].map(value => String(value || "").normalize("NFKC")).join(" ");
      return samePartner && monthTerms.some(term => searchText.includes(term));
    }));
    totalPages = Math.min(50, Number(result.data?.pagination?.total_pages || 1));
    page += 1;
  } while (page <= totalPages);
  if (found.length !== 1) throw new Error(found.length ? "MFC_INVOICE_NUMBER_AMBIGUOUS" : "MFC_INVOICE_NOT_FOUND");
  return found[0];
}

export async function getMfcBillingById(env, billingId) {
  return (await mfcRequest(env, `/billings/${encodeURIComponent(validateBillingId(billingId))}`)).data;
}

export function validateBillingId(value) {
  const id = String(value || "").trim();
  if (!/^[A-Za-z0-9_-]{1,100}$/.test(id)) throw new Error("INVALID_BILLING_ID");
  return id;
}

export function validateBillingUpdate(input) {
  const body = {};
  if (Object.prototype.hasOwnProperty.call(input || {}, "dueDate")) {
    const dueDate = String(input.dueDate || "");
    const parsed = new Date(`${dueDate}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dueDate) || Number.isNaN(parsed.valueOf()) || parsed.toISOString().slice(0, 10) !== dueDate) throw new Error("INVALID_DUE_DATE");
    body.due_date = dueDate;
  }
  if (Object.prototype.hasOwnProperty.call(input || {}, "transferInfo")) {
    const transferInfo = String(input.transferInfo ?? "");
    if (transferInfo.length > 250) throw new Error("TRANSFER_INFO_TOO_LONG");
    body.payment_condition = transferInfo;
  }
  if (!Object.keys(body).length || Object.keys(input || {}).some(key => !["dueDate", "transferInfo"].includes(key))) throw new Error("INVALID_BILLING_UPDATE_FIELDS");
  return body;
}

export async function updateMfcBilling(env, billingId, input) {
  await requireWriteScope(env);
  const id = validateBillingId(billingId);
  const body = validateBillingUpdate(input);
  return (await mfcRequest(env, `/billings/${encodeURIComponent(id)}`, { method: "PUT", body })).data;
}

export function validatePaymentStatus(input) {
  const status = String(input?.paymentStatus ?? "");
  if (!new Set(["0", "1", "2"]).has(status)) throw new Error("INVALID_PAYMENT_STATUS");
  return { payment_status: status };
}

export async function updateMfcPaymentStatus(env, billingId, input) {
  await requireWriteScope(env);
  const id = validateBillingId(billingId);
  const body = validatePaymentStatus(input);
  return (await mfcRequest(env, `/billings/${encodeURIComponent(id)}/payment_status`, { method: "PUT", body })).data;
}

async function requireWriteScope(env) {
  const row = await storedTokenRow(env);
  if (!String(row?.scope || "").split(/\s+/).includes("mfc/invoice/data.write")) throw new Error("MFC_WRITE_SCOPE_REQUIRED");
}

export async function downloadMfcBillingPdf(env, billing) {
  const target = new URL(String(billing?.pdf_url || ""));
  if (target.protocol !== "https:" || target.hostname !== "invoice.moneyforward.com" || !["/api/v3/billings/file.pdf"].includes(target.pathname) && !/^\/api\/v3\/billings\/[A-Za-z0-9_-]+\.pdf$/.test(target.pathname)) throw new Error("MFC_PDF_URL_NOT_ALLOWED");
  const token = await accessToken(env);
  const response = await fetch(target, { headers: { authorization: `Bearer ${token}`, accept: "application/pdf" } });
  if (!response.ok || !(response.headers.get("content-type") || "").toLowerCase().includes("pdf")) throw new Error("MFC_PDF_DOWNLOAD_FAILED");
  return response;
}
