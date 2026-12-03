// Single HTTP client for the whole app. Every call goes through the API gateway (/api).
const KEY = 'insureflow.session';

export const session = {
  get: () => JSON.parse(localStorage.getItem(KEY) || 'null'),
  set: (s) => localStorage.setItem(KEY, JSON.stringify(s)),
  clear: () => localStorage.removeItem(KEY),
};

export class ApiError extends Error {
  constructor(status, message, code) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

async function refresh() {
  const s = session.get();
  if (!s?.refreshToken) return false;
  const r = await fetch('/api/auth/refresh', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: s.refreshToken }),
  });
  if (!r.ok) return false;
  session.set(await r.json());
  return true;
}

export async function api(path, { method = 'GET', body, headers = {}, retry = true } = {}) {
  const s = session.get();
  const r = await fetch(`/api${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(s?.accessToken ? { authorization: `Bearer ${s.accessToken}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (r.status === 401 && retry && (await refresh())) return api(path, { method, body, headers, retry: false });
  if (r.status === 204) return null;
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const detail = Array.isArray(data?.detail) ? data.detail.map((d) => d.msg || JSON.stringify(d)).join('; ') : data?.detail;
    const msg = data?.error?.message || detail || `Request failed (${r.status})`;
    if (r.status === 401) session.clear();
    throw new ApiError(r.status, msg, data?.error?.code);
  }
  return data;
}

/** Authenticated binary download (PDFs from document-service). Saves the file via a temporary object URL. */
export async function download(path, fallbackName = 'document.pdf', retry = true) {
  const s = session.get();
  const r = await fetch(`/api${path}`, { headers: s?.accessToken ? { authorization: `Bearer ${s.accessToken}` } : {} });
  if (r.status === 401 && retry && (await refresh())) return download(path, fallbackName, false);
  if (!r.ok) {
    const data = await r.json().catch(() => ({}));
    throw new ApiError(r.status, data?.error?.message || `Download failed (${r.status})`, data?.error?.code);
  }
  const name = /filename="([^"]+)"/.exec(r.headers.get('content-disposition') || '')?.[1] || fallbackName;
  const url = URL.createObjectURL(await r.blob());
  const a = Object.assign(document.createElement('a'), { href: url, download: name });
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

/** Authenticated binary upload (claim evidence). Sends the file bytes as the request body. */
export async function upload(path, file, retry = true) {
  const s = session.get();
  const r = await fetch(`/api${path}`, {
    method: 'POST',
    headers: {
      'content-type': file.type || 'application/octet-stream',
      ...(s?.accessToken ? { authorization: `Bearer ${s.accessToken}` } : {}),
    },
    body: file,
  });
  if (r.status === 401 && retry && (await refresh())) return upload(path, file, false);
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new ApiError(r.status, data?.error?.message || `Upload failed (${r.status})`, data?.error?.code);
  return data;
}

export const DOC_TYPE_LABEL = {
  POLICY_SCHEDULE: 'Policy schedule',
  CLAIM_DECISION_LETTER: 'Claim decision letter',
  POLICY_WORDING: 'Policy wording',
  UPLOADED_DOCUMENT: 'Policy document',
  CLAIM_EVIDENCE: 'Claim evidence',
};

export const inr = (n) =>
  n == null ? '—' : `₹${Number(n).toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
export const day = (d) => (d ? String(d).slice(0, 10) : '—');
