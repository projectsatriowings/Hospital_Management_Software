const rawApiUrl = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1').trim().replace(/\/+$/, '');
const API_BASE = rawApiUrl.endsWith('/api/v1') ? rawApiUrl : `${rawApiUrl}/api/v1`;

// Strip undefined/null/empty values before building query strings.
// (URLSearchParams would otherwise send the literal text "undefined",
// which APIs then treat as a real filter value and return no results.)
function toCleanParams(params?: Record<string, any>): Record<string, string> {
  const clean: Record<string, string> = {};
  if (params) {
    Object.entries(params).forEach(([key, val]) => {
      if (val !== undefined && val !== null && val !== '') clean[key] = String(val);
    });
  }
  return clean;
}

export class ApiClientError extends Error {
  public code: string;
  public details?: any[];
  public status: number;

  constructor(message: string, code: string = 'API_ERROR', status: number = 500, details?: any[]) {
    super(message);
    this.name = 'ApiClientError';
    this.code = code;
    this.status = status;
    this.details = details;
  }
}

let inMemoryAccessToken: string | null = null;
let refreshSessionPromise: Promise<boolean> | null = null;

interface ClientCacheEntry {
  promise?: Promise<any>;
  value?: any;
  expiresAt: number;
}
const clientGetCache = new Map<string, ClientCacheEntry>();

export function invalidateClientGetCache(prefix?: string) {
  if (!prefix) {
    clientGetCache.clear();
    return;
  }
  for (const key of clientGetCache.keys()) {
    if (key.startsWith(prefix)) clientGetCache.delete(key);
  }
}

function cachedGet<T>(key: string, fetcher: () => Promise<T>, ttlMs = 30_000): Promise<T> {
  if (typeof window === 'undefined') return fetcher();
  const now = Date.now();
  const entry = clientGetCache.get(key);
  if (entry) {
    if (entry.value !== undefined && entry.expiresAt > now) {
      return Promise.resolve(entry.value as T);
    }
    if (entry.promise) {
      return entry.promise as Promise<T>;
    }
  }
  const promise = fetcher()
    .then((res) => {
      clientGetCache.set(key, { value: res, expiresAt: Date.now() + ttlMs });
      return res;
    })
    .catch((err) => {
      clientGetCache.delete(key);
      throw err;
    });
  clientGetCache.set(key, { promise, expiresAt: now + ttlMs });
  return promise;
}

export function setSessionAccessToken(token: string | null) {
  inMemoryAccessToken = token;
  if (typeof window !== 'undefined') {
    try {
      if (token) {
        sessionStorage.setItem('hms_tab_access_token', token);
      } else {
        sessionStorage.removeItem('hms_tab_access_token');
      }
    } catch {}
  }
}

export function clearClientSessionState() {
  inMemoryAccessToken = null;
  clientGetCache.clear();
  if (typeof window !== 'undefined') {
    try {
      sessionStorage.removeItem('hms_tab_access_token');
      sessionStorage.removeItem('hms_tab_user_id');
      sessionStorage.removeItem('hms_tab_tenant_id');
      sessionStorage.removeItem('hms_tab_branch_id');
    } catch {}
    localStorage.removeItem('hms_access_token');
    localStorage.removeItem('hms_refresh_token');
    localStorage.removeItem('hms_tenant_id');
    localStorage.removeItem('hms_user');
    localStorage.removeItem('hms_selected_branch_id');
    localStorage.removeItem('hms_selected_branch');
    localStorage.removeItem('hms_enabled_modules');
    window.dispatchEvent(new Event('hms:session-cleared'));
  }
}

function getStoredToken(): string | null {
  if (inMemoryAccessToken) return inMemoryAccessToken;
  if (typeof window !== 'undefined') {
    try {
      const tabToken = sessionStorage.getItem('hms_tab_access_token');
      if (tabToken) {
        inMemoryAccessToken = tabToken;
        return tabToken;
      }
    } catch {}
  }
  return null;
}

function getStoredTenantId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const tabTenant = sessionStorage.getItem('hms_tab_tenant_id');
    if (tabTenant) return tabTenant;
  } catch {}
  return localStorage.getItem('hms_tenant_id');
}

function getStoredBranchId(): string | null {
  if (typeof window === 'undefined') return null;
  try {
    const tabBranch = sessionStorage.getItem('hms_tab_branch_id');
    if (tabBranch) return tabBranch;
  } catch {}
  return localStorage.getItem('hms_selected_branch_id');
}

async function refreshSession(): Promise<boolean> {
  if (refreshSessionPromise) return refreshSessionPromise;
  const runRefresh = async (): Promise<boolean> => {
    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), 8_000) : null;
    try {
      const refreshRes = await fetch(API_BASE + '/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        signal: controller?.signal,
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
        },
        body: JSON.stringify({}),
      });
      if (timer) clearTimeout(timer);
      const refreshJson = await refreshRes.json().catch(() => ({}));
      if (refreshRes.ok) {
        const expectedTabUser =
          typeof window !== 'undefined' ? sessionStorage.getItem('hms_tab_user_id') : null;
        const refreshedUserId = refreshJson.data?.user?.id;
        if (expectedTabUser && refreshedUserId && expectedTabUser !== refreshedUserId) {
          return false;
        }
        if (refreshJson.data?.accessToken) {
          setSessionAccessToken(refreshJson.data.accessToken);
        }
        return true;
      }
      return false;
    } catch {
      if (timer) clearTimeout(timer);
      return false;
    }
  };
  refreshSessionPromise = (async () => {
    try {
      if (typeof navigator !== 'undefined' && navigator.locks?.request) {
        return await navigator.locks.request('hms_refresh_lock', runRefresh);
      }
      return await runRefresh();
    } finally {
      refreshSessionPromise = null;
    }
  })();
  return refreshSessionPromise;
}

export async function request<T = any>(
  endpoint: string,
  options: RequestInit & { timeoutMs?: number } = {}
): Promise<{ success: boolean; data: T; meta?: any; pagination?: any; message?: string; displayBoard?: any }> {
  const token = getStoredToken();
  const tenantId = getStoredTenantId();
  const branchId = getStoredBranchId();
  const { timeoutMs, ...fetchOptions } = options;

  const headers: Record<string, string> = {
    'X-Requested-With': 'XMLHttpRequest',
    ...(fetchOptions.headers as Record<string, string>),
  };

  // When sending FormData (e.g. multipart audio), let the browser set
  // Content-Type with the correct multipart boundary automatically.
  const isFormData = fetchOptions.body instanceof FormData;
  if (!isFormData) {
    headers['Content-Type'] = 'application/json';
  }

  if (token) {
    headers['Authorization'] = 'Bearer ' + token;
  }
  if (tenantId) {
    headers['X-Tenant-Id'] = tenantId;
  }
  if (branchId) {
    headers['X-Branch-Id'] = branchId;
  }

  const cleanEndpoint = endpoint.startsWith('/') ? endpoint : '/' + endpoint;
  const url = API_BASE + cleanEndpoint;

  const method = (fetchOptions.method || 'GET').toUpperCase();
  const isMutation = method !== 'GET' && method !== 'HEAD';
  const effectiveTimeoutMs = timeoutMs ?? (isFormData ? 60_000 : isMutation ? 35_000 : 30_000);
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  let timedOut = false;
  const externalSignal = fetchOptions.signal;
  const onExternalAbort = () => controller?.abort();
  if (externalSignal && controller) {
    if (externalSignal.aborted) controller.abort();
    else externalSignal.addEventListener('abort', onExternalAbort, { once: true });
  }
  const timeoutTimer = controller
    ? setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, effectiveTimeoutMs)
    : null;

  try {
    const res = await fetch(url, {
      cache: 'no-store',
      ...fetchOptions,
      signal: controller?.signal ?? externalSignal,
      credentials: 'include',
      headers,
    });
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);

    const json = await res.json().catch(() => ({}));

    if (res.ok && options.method && options.method.toUpperCase() !== 'GET') {
      invalidateClientGetCache();
    }

    if (!res.ok) {
      const isGet = !fetchOptions.method || fetchOptions.method.toUpperCase() === 'GET';
      const isGetRetried = Boolean((options as any)._getRetried);
      if (isGet && !isGetRetried && (res.status === 502 || res.status === 503 || res.status === 504)) {
        await new Promise((r) => setTimeout(r, 300));
        return request<T>(endpoint, { ...options, _getRetried: true } as any);
      }

      // Attempt silent session refresh via HttpOnly refresh cookie on 401
      const isRetried = (options as any)._retried;
      const isAuthEndpoint =
        cleanEndpoint.includes('/auth/login') ||
        cleanEndpoint.includes('/auth/refresh') ||
        cleanEndpoint.includes('/auth/demo-login') ||
        cleanEndpoint.includes('/auth/mfa/verify') ||
        cleanEndpoint.includes('/auth/logout');
      if (res.status === 401 && typeof window !== 'undefined' && !isAuthEndpoint) {
        if (!isRetried) {
          const refreshed = await refreshSession();
          if (refreshed) {
            return request<T>(endpoint, {
              ...options,
              _retried: true,
            } as any);
          }
        }

        clearClientSessionState();
        if (window.location.pathname !== '/login') {
          const redirect = encodeURIComponent(window.location.pathname + window.location.search);
          window.location.href = `/login?redirect=${redirect}&reason=session_expired`;
        }
      }

      const err = json?.error || {};
      throw new ApiClientError(
        err.message || 'Request failed with status ' + res.status,
        err.code || 'HTTP_ERROR',
        res.status,
        err.details
      );
    }

    return json;
  } catch (error: any) {
    if (timeoutTimer) clearTimeout(timeoutTimer);
    if (externalSignal) externalSignal.removeEventListener('abort', onExternalAbort);
    if (error instanceof ApiClientError) throw error;
    if (!timedOut && (externalSignal?.aborted || error?.name === 'AbortError')) {
      throw new ApiClientError('Request cancelled', 'REQUEST_ABORTED', 0);
    }
    if (timedOut) {
      throw new ApiClientError(
        `Request timed out after ${Math.round(effectiveTimeoutMs / 1000)}s. Please check your connection and try again.`,
        'REQUEST_TIMEOUT',
        408
      );
    }
    const isGet = !fetchOptions.method || fetchOptions.method.toUpperCase() === 'GET';
    const isGetRetried = Boolean((options as any)._getRetried);
    if (isGet && !isGetRetried && !externalSignal?.aborted) {
      await new Promise((r) => setTimeout(r, 300));
      return request<T>(endpoint, { ...options, _getRetried: true } as any);
    }
    throw new ApiClientError(error?.message || 'Network request failed', 'NETWORK_ERROR', 0);
  }
}

// ==========================================
// AUTH API
// ==========================================

export const authApi = {
  getGuide: async () => request('/auth/guide', { method: 'GET' }),
  saveGuide: async (event: { event: string; page?: string }) =>
    request('/auth/guide', { method: 'POST', body: JSON.stringify(event) }),
  getDemoAccounts: async () => request('/auth/demo-accounts', { method: 'GET' }),
  getDemoStatus: async () => request('/auth/demo-status', { method: 'GET' }),
  demoLogin: async (type: 'platform_admin' | 'hospital_admin') => {
    clientGetCache.clear();
    return request('/auth/demo-login', {
      method: 'POST',
      body: JSON.stringify({ type }),
    });
  },
  login: async (credentials: { email: string; password: string }) => {
    clientGetCache.clear();
    return request('/auth/login', {
      method: 'POST',
      body: JSON.stringify(credentials),
    });
  },
  forgotPassword: async (email: string) => {
    return request('/auth/forgot-password', {
      method: 'POST',
      body: JSON.stringify({ email }),
    });
  },
  resetPassword: async (data: { email: string; code: string; newPassword: string }) => {
    return request('/auth/reset-password', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  verifyMfa: async (data: { mfaToken: string; code: string }) => {
    clientGetCache.clear();
    return request('/auth/mfa/verify', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getMfaStatus: async () => request('/auth/mfa'),
  setupMfa: async (password: string) =>
    request('/auth/mfa/setup', { method: 'POST', body: JSON.stringify({ password }) }),
  enableMfa: async (code: string) =>
    request('/auth/mfa/enable', { method: 'POST', body: JSON.stringify({ code }) }),
  disableMfa: async (data: { password: string; code: string }) =>
    request('/auth/mfa/disable', { method: 'POST', body: JSON.stringify(data) }),
  changePassword: async (data: { currentPassword: string; newPassword: string }) =>
    request('/auth/change-password', { method: 'POST', body: JSON.stringify(data) }),
  refresh: async () => {
    return request('/auth/refresh', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },
  logout: async () => {
    try {
      await request('/auth/logout', { method: 'POST', body: JSON.stringify({}) });
    } finally {
      clearClientSessionState();
    }
  },
  getCapabilities: async () =>
    cachedGet('auth:capabilities', () => request('/auth/capabilities'), 30_000),
  getMe: async () => cachedGet('auth:me', () => request('/auth/me'), 30_000),
};

// ==========================================
// PATIENTS API
// ==========================================

export const patientsApi = {
  list: async (params?: { q?: string; page?: number; limit?: number; gender?: string; status?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.q) searchParams.set('q', params.q);
    if (params?.page) searchParams.set('page', String(params.page));
    if (params?.limit) searchParams.set('limit', String(params.limit));
    if (params?.gender) searchParams.set('gender', params.gender);
    if (params?.status) searchParams.set('status', params.status);

    const qs = searchParams.toString();
    return request('/patients' + (qs ? '?' + qs : ''));
  },

  getAll: async (params?: any) => {
    return patientsApi.list(params);
  },

  get: async (id: string) => {
    return request('/patients/' + id);
  },

  create: async (data: any) => {
    return request('/patients', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  update: async (id: string, data: any) => {
    return request('/patients/' + id, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  checkDuplicates: async (params: { firstName?: string; lastName?: string; mobile?: string; dateOfBirth?: string }) => {
    const searchParams = new URLSearchParams();
    if (params.firstName) searchParams.set('firstName', params.firstName);
    if (params.lastName) searchParams.set('lastName', params.lastName);
    if (params.mobile) searchParams.set('mobile', params.mobile);
    if (params.dateOfBirth) searchParams.set('dateOfBirth', params.dateOfBirth);

    return request('/patients/duplicates?' + searchParams.toString());
  },

  merge: async (data: { sourcePatientId: string; targetPatientId: string; reason: string }) => {
    return request('/patients/merge', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  confirmNKDA: async (patientId: string) => {
    return request('/patients/' + patientId + '/nkda', {
      method: 'POST',
    });
  },

  addAllergy: async (patientId: string, data: { allergen: string; reaction?: string; severity?: string; notes?: string }) => {
    return request('/patients/' + patientId + '/allergies', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  addAlert: async (patientId: string, data: { alertType: string; description: string; severity: string }) => {
    return request('/patients/' + patientId + '/alerts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  resolveAlert: async (patientId: string, alertId: string, resolutionNote?: string) => {
    return request('/patients/' + patientId + '/alerts/' + alertId + '/resolve', {
      method: 'PATCH',
      body: JSON.stringify({ resolutionNote }),
    });
  },

  getClinicalRecord: async (patientId: string) => {
    return request('/patients/' + patientId + '/clinical-record');
  },

  addDocument: async (patientId: string, data: { title: string; documentType: string; fileUrl: string; fileSize?: number; mimeType?: string }) => {
    return request('/patients/' + patientId + '/documents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  removeDocument: async (patientId: string, documentId: string) => {
    return request('/patients/' + patientId + '/documents/' + documentId, {
      method: 'DELETE',
    });
  },

  uploadDocumentMultipart: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const token = getStoredToken();
    const tenantId = getStoredTenantId();
    const branchId = getStoredBranchId();

    const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (tenantId) headers['X-Tenant-Id'] = tenantId;
    if (branchId) headers['X-Branch-Id'] = branchId;

    const res = await fetch((process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1') + '/platform/files/upload-multipart', {
      method: 'POST',
      credentials: 'include',
      headers,
      body: formData,
    });

    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(json?.error?.message || json?.message || 'File upload failed');
    }
    return json;
  },

  printDocument: async (fileUrl: string, title: string = 'Print Document') => {
    const preOpened = window.open('', '_blank', 'width=900,height=950');
    if (!preOpened) {
      throw new Error('Popup blocked. Please allow popups to open the print preview.');
    }
    preOpened.document.open();
    preOpened.document.write(
      `<!doctype html><html><head><title>${title}</title></head><body style="font-family:Arial,sans-serif;padding:32px;text-align:center"><h3>Preparing report for print…</h3><p>Please wait a moment.</p></body></html>`
    );
    preOpened.document.close();

    const fullUrl = fileUrl.startsWith('http')
      ? fileUrl
      : API_BASE + (fileUrl.startsWith('/api/v1') ? fileUrl.replace(/^\/api\/v1/, '') : fileUrl.startsWith('/') ? fileUrl : '/' + fileUrl);

    const doFetch = async () => {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        return await fetch(fullUrl, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
            ...(branchId ? { 'X-Branch-Id': branchId } : {}),
          },
        });
      } finally {
        clearTimeout(timer);
      }
    };

    try {
      let res = await doFetch();
      if (res.status === 401 && (await refreshSession())) {
        res = await doFetch();
      }
      if (!res.ok) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || `Failed to load report (HTTP ${res.status})`);
      }
      const contentType = res.headers.get('content-type') || '';
      if (contentType.includes('application/json')) {
        const errJson = await res.json().catch(() => ({}));
        throw new Error(errJson?.error?.message || 'Unexpected JSON response instead of document');
      }
      const blob = await res.blob();
      if (blob.size === 0) {
        throw new Error('Report file is empty (0 bytes).');
      }
      const objectUrl = window.URL.createObjectURL(blob);
      if (blob.type.startsWith('image/')) {
        preOpened.document.open();
        preOpened.document.write(
          `<!doctype html><html><head><title>${title}</title><style>@page{margin:10mm}body{margin:0;display:flex;justify-content:center;align-items:flex-start}img{max-width:100%;height:auto}</style></head><body><img src="${objectUrl}" onload="window.print()" /></body></html>`
        );
        preOpened.document.close();
      } else {
        preOpened.location.href = objectUrl;
      }
      setTimeout(() => window.URL.revokeObjectURL(objectUrl), 120_000);
    } catch (err) {
      if (!preOpened.closed) preOpened.close();
      throw err;
    }
  },

  downloadDocument: async (fileUrl: string, filename: string, isView: boolean = false) => {
    // If it's a legacy external URL, open directly
    if (fileUrl.startsWith('http://') || fileUrl.startsWith('https://')) {
      window.open(fileUrl, '_blank');
      return;
    }

    const fullUrl = fileUrl.startsWith('http')
      ? fileUrl
      : API_BASE + (fileUrl.startsWith('/api/v1') ? fileUrl.replace(/^\/api\/v1/, '') : fileUrl.startsWith('/') ? fileUrl : '/' + fileUrl);

    const doFetch = async () => {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 30_000);
      try {
        return await fetch(fullUrl, {
          method: 'GET',
          credentials: 'include',
          signal: controller.signal,
          headers: {
            'X-Requested-With': 'XMLHttpRequest',
            ...(token ? { Authorization: `Bearer ${token}` } : {}),
            ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
            ...(branchId ? { 'X-Branch-Id': branchId } : {}),
          },
        });
      } catch (err: any) {
        if (err?.name === 'AbortError') {
          throw new Error('Document download timed out. Please retry.');
        }
        throw err;
      } finally {
        clearTimeout(timer);
      }
    };

    let res = await doFetch();
    if (res.status === 401 && (await refreshSession())) {
      res = await doFetch();
    }

    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson?.error?.message || `Failed to download file (HTTP ${res.status})`);
    }

    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson?.error?.message || 'Unexpected JSON response instead of document');
    }

    const disposition = res.headers.get('content-disposition') || '';
    const cdMatch = disposition.match(/filename\*?=(?:UTF-8'')?["']?([^"';]+)["']?/i);
    const resolvedFilename = cdMatch?.[1]?.trim() || filename;

    const blob = await res.blob();
    if (blob.size === 0) {
      throw new Error('Generated document is empty (0 bytes). Please retry.');
    }
    const objectUrl = window.URL.createObjectURL(blob);
    let previewOpened = false;

    if (isView) {
      const win = window.open(objectUrl, '_blank', 'noopener');
      if (win) {
        previewOpened = true;
      } else {
        const a = document.createElement('a');
        a.style.display = 'none';
        a.href = objectUrl;
        a.download = resolvedFilename;
        document.body.appendChild(a);
        a.click();
        document.body.removeChild(a);
      }
    } else {
      const a = document.createElement('a');
      a.style.display = 'none';
      a.href = objectUrl;
      a.download = resolvedFilename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
    }
    setTimeout(() => window.URL.revokeObjectURL(objectUrl), 60_000);
    return { filename: resolvedFilename, sizeBytes: blob.size, previewOpened };
  },

  addConsent: async (patientId: string, data: { consentType: string; notes?: string; witnessName?: string; expiresAt?: string }) => {
    return request('/patients/' + patientId + '/consents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /** Electronic Medical Record summary (history, diagnoses, reports, treatments, follow-ups). */
  getEmr: async (patientId: string) => request<any>('/patients/' + patientId + '/emr'),

  getTimeline: async (patientId: string) => {
    return request('/patients/' + patientId + '/timeline');
  },
};

// ==========================================
// ENCOUNTERS API
// ==========================================

export const encountersApi = {
  /** Current admission or open visit for the patient (never creates a new one). */
  getActiveForPatient: async (patientId: string) =>
    request<{ encounterId: string; admissionId?: string; source: 'ADMISSION' | 'VISIT' }>(
      '/patients/' + patientId + '/active-encounter'
    ),
  create: async (data: any) => request('/opd/encounters', { method: 'POST', body: JSON.stringify(data) }),
  get: async (id: string) => request('/opd/encounters/' + id),
  list: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/opd/encounters' + (qs ? '?' + qs : ''));
  },
};

// ==========================================
// SCHEDULING API
// ==========================================

export const myLeaveApi = {
  getMySchedule: async () => request('/hr/my-schedule'),
  saveMySchedule: async (data: { days: any[] }) =>
    request('/hr/my-schedule', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getMyLeaves: async () => request('/hr/my-leaves'),
  submitMyLeave: async (data: {
    fromDate: string;
    toDate: string;
    leaveType: 'FULL_DAY' | 'HALF_DAY_MORNING' | 'HALF_DAY_AFTERNOON';
    reason: string;
  }) =>
    request('/hr/my-leaves', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const doctorSelfApi = {
  getMySchedule: async () => request('/doctors/me/schedule'),
  saveMySchedule: async (data: { days: any[]; slotDuration: number }) =>
    request('/doctors/me/schedule', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getMyLeaves: async (params?: { from?: string; to?: string }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/doctors/me/leaves' + (qs ? `?${qs}` : ''));
  },
  submitMyLeave: async (data: {
    fromDate: string;
    toDate: string;
    leaveType: 'FULL_DAY' | 'HALF_DAY_MORNING' | 'HALF_DAY_AFTERNOON';
    reason: string;
  }) =>
    request('/doctors/me/leaves', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  editMyLeave: async (
    id: string,
    data: { fromDate: string; toDate: string; leaveType: string; reason: string }
  ) =>
    request(`/doctors/me/leaves/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    }),
  amendMyLeave: async (
    id: string,
    data: { fromDate: string; toDate: string; leaveType: string; reason: string; amendmentReason: string }
  ) =>
    request(`/doctors/me/leaves/${id}/amend`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  cancelMyLeave: async (id: string, reason?: string) =>
    request(`/doctors/me/leaves/${id}/cancel`, {
      method: 'POST',
      body: JSON.stringify({ reason: reason || '' }),
    }),
  getMyLeaveHistory: async (id: string) => request(`/doctors/me/leaves/${id}/history`),
};

export const schedulingApi = {
  getDoctors: async () => request('/scheduling/doctors'),
  getDepartments: async () => request('/scheduling/departments'),
  getSchedules: async (params?: { branchId?: string; doctorId?: string }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/scheduling/schedules' + (qs ? '?' + qs : ''));
  },

  createSchedule: async (data: any) => {
    return request('/scheduling/schedules', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  deleteSchedule: async (id: string) =>
    request(`/scheduling/schedules/${encodeURIComponent(id)}`, { method: 'DELETE' }),

  getSlots: async (doctorId: string, date: string, branchId?: string) => {
    const qs = new URLSearchParams({ doctorId, date });
    if (branchId) qs.set('branchId', branchId);
    return request('/scheduling/slots?' + qs.toString());
  },

  getAppointments: async (params?: { doctorId?: string; patientId?: string; date?: string; status?: string; branchId?: string; type?: string; search?: string; limit?: number; page?: number }) => {
    const cleanParams: Record<string, string> = {};
    if (params) {
      Object.entries(params).forEach(([key, val]) => {
        if (val !== undefined && val !== '') cleanParams[key] = val as string;
      });
    }
    const searchParams = new URLSearchParams(cleanParams);
    const qs = searchParams.toString();
    return request('/scheduling/appointments' + (qs ? '?' + qs : ''), { timeoutMs: 30_000 });
  },

  bookAppointment: async (data: any) => {
    return request('/scheduling/appointments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  rescheduleAppointment: async (id: string, data: { newDate: string; newStartTime: string; newEndTime: string; reason?: string }) => {
    return request('/scheduling/appointments/' + id + '/reschedule', {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  cancelAppointment: async (id: string, reason: string) => {
    return request('/scheduling/appointments/' + id + '/cancel', {
      method: 'PUT',
      body: JSON.stringify({ reason }),
    });
  },

  getDoctorLeaves: async () => {
    return request('/scheduling/doctor-leaves');
  },

  checkAppointmentAvailability: async (id: string) => {
    return request('/scheduling/appointments/' + id + '/availability');
  },

  confirmAppointment: async (id: string) => {
    return request('/scheduling/appointments/' + id + '/confirm', {
      method: 'POST',
    });
  },

  rejectAppointment: async (id: string, reason: string) => {
    return request('/scheduling/appointments/' + id + '/reject', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },

  checkIn: async (appointmentId: string) => {
    return request('/scheduling/appointments/' + appointmentId + '/check-in', {
      method: 'POST',
      timeoutMs: 30_000,
    });
  },

  getQueue: async (params?: { branchId?: string; doctorId?: string; status?: string; date?: string }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/scheduling/queue' + (qs ? '?' + qs : ''), { timeoutMs: 30_000 });
  },

  updateQueueStatus: async (id: string, status: string) => {
    return request('/scheduling/queue/' + id + '/status', {
      method: 'PUT',
      body: JSON.stringify({ status }),
      timeoutMs: 30_000,
    });
  },

  getDisplayBoard: async (branchId?: string) => {
    const qs = branchId ? '?branchId=' + branchId : '';
    return request('/scheduling/queue/display' + qs, { timeoutMs: 30_000 });
  },
};

// ==========================================
// OPD API
// ==========================================

export const opdApi = {
  getEncounters: async (params?: { patientId?: string; doctorId?: string; status?: string; date?: string }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/opd/encounters' + (qs ? '?' + qs : ''));
  },

  startEncounter: async (data: { patientId: string; doctorId: string; branchId: string; departmentId: string; appointmentId?: string; type?: string; triageOnly?: boolean }) => {
    return request('/opd/encounters', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getEncounter: async (id: string) => {
    return request('/opd/encounters/' + id, { timeoutMs: 30_000 });
  },

  recordVitals: async (encounterId: string, data: any) => {
    return request('/opd/encounters/' + encounterId + '/vitals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  recordSoap: async (encounterId: string, data: any) => {
    return request('/opd/encounters/' + encounterId + '/soap', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  addDiagnosis: async (encounterId: string, data: { description: string; diagnosisCode?: string; type?: string; notes?: string }) => {
    return request('/opd/encounters/' + encounterId + '/diagnoses', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /** Medicines of this hospital's pharmacy, with stock, for the prescription pad. */
  searchMedicines: async (q: string, signal?: AbortSignal) => {
    return request('/opd/medicines?q=' + encodeURIComponent(q), { signal });
  },

  createPrescription: async (
    encounterId: string,
    data: {
      items: any[];
      notes?: string;
      overrideAllergyAlerts?: boolean;
      overrideDuplicateAlerts?: boolean;
      overrideRationale?: string;
    }
  ) => {
    return request('/opd/encounters/' + encounterId + '/prescriptions', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  /** AI: turn a dictated transcript into draft prescription items (nothing is saved). */
  setVoiceConsent: async (encounterId: string, granted: boolean, reason?: string) => {
    return request<{
      consented: boolean;
      grantedAt: string | null;
      withdrawnAt: string | null;
      recordedById: string | null;
      recordedByName: string | null;
      patientId: string;
      encounterId: string;
    }>('/opd/encounters/' + encounterId + '/voice-consent', {
      method: 'POST',
      body: JSON.stringify({ granted, reason }),
    });
  },

  voiceParsePrescription: async (encounterId: string, transcript: string) => {
    return request<{
      items: any[];
      notes: string;
      allergyConflicts: Array<{ medicationName: string; allergen: string; severity: string; warning: string }>;
      source: 'ai';
    }>('/opd/encounters/' + encounterId + '/prescriptions/voice-parse', {
      method: 'POST',
      body: JSON.stringify({ transcript }),
    });
  },

  /** Fast single-hop: upload audio blob -> speech service -> allergy check -> draft Rx. */
  voiceToRx: async (encounterId: string, audioBlob: Blob) => {
    const formData = new FormData();
    formData.append('audio', audioBlob, audioBlob.type === 'audio/wav' ? 'audio.wav' : 'audio.webm');
    return request<{
      raw_text: string;
      verified_text: string;
      corrections: Array<{ original: string; corrected: string; confidence?: number }>;
      stt_alerts: Array<{ type: string; message: string; severity?: 'low' | 'medium' | 'high' }>;
      items: Array<{
        medicationName: string;
        strength: string;
        dosage: string;
        route: string;
        frequency: string;
        duration: string;
        durationDays: number | null;
        timing: string;
        instructions: string;
        source_snippet?: string;
        incompleteFields: string[];
        quantity?: number;
        genericName?: string;
        reviewReasons?: string[];
        suggestions?: Array<{ medicationName: string; genericName: string }>;
      }>;
      notes: string;
      allergy_conflicts: Array<{ medicationName: string; allergen: string; severity: string; warning: string }>;
      timing_ms: { stt: number; parse: number; total: number };
      ai_fallback: boolean;
      source: 'ai' | 'stt_only';
    }>('/opd/encounters/' + encounterId + '/prescriptions/voice-to-rx', {
      method: 'POST',
      body: formData as any,
    });
  },

  createInvestigation: async (encounterId: string, data: { items: any[]; priority?: string; notes?: string }) => {
    return request('/opd/encounters/' + encounterId + '/investigations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  createReferral: async (encounterId: string, data: any) => {
    return request('/opd/encounters/' + encounterId + '/referrals', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  createAdmissionAdvice: async (
    encounterId: string,
    data: { wardType: string; priority: 'ROUTINE' | 'URGENT' | 'EMERGENCY'; reason: string; estimatedDays?: number; notes?: string }
  ) => {
    return request('/opd/encounters/' + encounterId + '/admission-advice', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  createCertificate: async (encounterId: string, data: any) => {
    return request('/opd/encounters/' + encounterId + '/certificates', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  closeEncounter: async (encounterId: string) => {
    return request('/opd/encounters/' + encounterId + '/close', {
      method: 'POST',
    });
  },

  reopenEncounter: async (encounterId: string, reason?: string) => {
    return request('/opd/encounters/' + encounterId + '/reopen', {
      method: 'POST',
      body: JSON.stringify(reason ? { reason } : {}),
    });
  },

  addAmendment: async (
    encounterId: string,
    data: { section: 'SOAP' | 'VITALS' | 'DIAGNOSIS' | 'PRESCRIPTION' | 'GENERAL'; reason: string; content: string }
  ) => {
    return request('/opd/encounters/' + encounterId + '/amendments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getPrintSummary: async (encounterId: string) => {
    return request('/opd/encounters/' + encounterId + '/print');
  },

  createFollowUp: async (
    encounterId: string,
    data: { followUpDate: string; reason?: string; instructions?: string }
  ) => {
    return request('/opd/encounters/' + encounterId + '/follow-ups', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getFollowUps: async (params?: { patientId?: string; doctorId?: string }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/opd/follow-ups' + (qs ? '?' + qs : ''));
  },
};

// ==========================================
// ENTERPRISE & MODULE MANAGER API
// ==========================================

export const enterpriseApi = {
  getModules: async () => {
    return request('/enterprise/modules');
  },

  toggleModule: async (moduleId: string, data: { enabled: boolean; autoEnableDependencies?: boolean }) => {
    return request('/enterprise/modules/' + moduleId, {
      method: 'PUT',
      body: JSON.stringify(data),
    });
  },

  applyPreset: async (presetId: string) => {
    return request('/enterprise/modules/apply-preset', {
      method: 'POST',
      body: JSON.stringify({ presetId }),
    });
  },

  getHospitals: async () => request('/enterprise/hospitals'),
  registerHospital: async (data: any) =>
    request('/enterprise/hospitals', { method: 'POST', body: JSON.stringify(data) }),
  getClientHospitals: async () => request('/enterprise/client-hospitals'),
  createClientHospital: async (data: Record<string, any>) =>
    request('/enterprise/client-hospitals', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  uploadLegalDoc: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/enterprise/client-hospitals/upload-doc`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Document upload failed');
    return json;
  },
  verifyClientHospital: async (
    hospitalId: string,
    data: { status: 'PENDING' | 'VERIFIED' | 'REJECTED'; note?: string }
  ) =>
    request(`/enterprise/client-hospitals/${hospitalId}/verify`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  fetchLegalDocObjectUrl: async (fileKey: string): Promise<string> => {
    const token = getStoredToken();
    const res = await fetch(`${API_BASE}/platform/files/download/${encodeURIComponent(fileKey)}`, {
      credentials: 'include',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error('Failed to download document');
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
  getCrossSiteMetrics: async () => request('/enterprise/cross-site-metrics'),
  getSubscriptions: async () => request('/enterprise/subscriptions'),
};

// ==========================================
// LICENSING API
// ==========================================

export const licensingApi = {
  getStatus: async () => {
    return cachedGet('licensing:status', () => request('/licensing/status'), 60_000);
  },
};

// ==========================================
// INVENTORY API
// ==========================================

export const inventoryApi = {
  listItems: async (params?: { q?: string }) => {
    const qs = params?.q ? `?q=${encodeURIComponent(params.q)}` : '';
    return request('/inventory/items' + qs);
  },

  getProducts: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/inventory/items' + qs);
  },

  getItem: async (id: string) => {
    return request('/inventory/items/' + id);
  },

  createItem: async (data: any) => {
    return request('/inventory/items', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  listLocations: async () => {
    return request('/inventory/locations');
  },

  createLocation: async (data: any) => {
    return request('/inventory/locations', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  listBatches: async (params?: { productId?: string; locationId?: string }) => {
    const searchParams = new URLSearchParams();
    if (params?.productId) searchParams.set('productId', params.productId);
    if (params?.locationId) searchParams.set('locationId', params.locationId);
    const qs = searchParams.toString();
    return request('/inventory/batches' + (qs ? '?' + qs : ''));
  },

  receiveBatch: async (data: any) => {
    return request('/inventory/batches', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  adjustStock: async (data: any) => {
    return request('/inventory/adjustments', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  transferStock: async (data: any) => {
    return request('/inventory/transfers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getAlerts: async () => {
    return request('/inventory/alerts');
  },

  getLedger: async (params?: { productId?: string }) => {
    const qs = params?.productId ? `?productId=${encodeURIComponent(params.productId)}` : '';
    return request('/inventory/ledger' + qs);
  },

  updateBatchStatus: async (batchId: string, data: { status: string; reason: string }) => {
    return request(`/inventory/batches/${batchId}/status`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },

  issueStock: async (data: {
    productId: string;
    locationId: string;
    quantity: number;
    departmentId?: string;
    patientId?: string;
    encounterId?: string;
    billable?: boolean;
    notes?: string;
    idempotencyKey?: string;
  }) => {
    return request('/inventory/issues', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getStockCounts: async () => {
    return request('/inventory/stock-counts');
  },

  createStockCount: async (data: {
    locationId: string;
    notes?: string;
    items: Array<{ batchId: string; physicalQty: number; reason?: string }>;
  }) => {
    return request('/inventory/stock-counts', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  approveStockCount: async (id: string) => {
    return request(`/inventory/stock-counts/${id}/approve`, {
      method: 'POST',
    });
  },

  getValuation: async () => {
    return request('/inventory/valuation');
  },

  getReorderPlan: async () => {
    return request('/inventory/reorder-plan');
  },
};

// ==========================================
// PHARMACY API
// ==========================================

export const pharmacyApi = {
  getQueue: async () => {
    return request('/pharmacy/queue');
  },

  getPrescription: async (id: string, opts?: { timeoutMs?: number; signal?: AbortSignal }) => {
    return request('/pharmacy/prescriptions/' + id, opts);
  },

  completePrescription: async (id: string) => {
    return request(`/pharmacy/prescriptions/${id}/complete`, { method: 'POST', body: JSON.stringify({}) });
  },
  dispense: async (data: any, idempotencyKey?: string) => {
    return request('/pharmacy/dispense', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  },

  posSale: async (data: any, idempotencyKey?: string) => {
    return request('/pharmacy/pos', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(data),
    });
  },

  getDispensings: async () => {
    return request('/pharmacy/dispensings');
  },

  getControlledRegister: async () => {
    return request('/pharmacy/controlled-register');
  },

  returnMedications: async (data: any) => {
    return request('/pharmacy/returns', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  createIndent: async (data: {
    prescriptionId: string;
    prescriptionItemId?: string;
    medicineName: string;
    requestedQty: number;
    patientId?: string;
    patientName?: string;
    prescriberName?: string;
    notes?: string;
  }) => {
    return request('/pharmacy/indents', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ==========================================
// EMERGENCY (ER) API
// ==========================================

export const emergencyApi = {
  fastRegister: async (data: any) => {
    return request('/emergency/fast-register', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  startTreatment: async (encounterId: string) =>
    request(`/emergency/encounters/${encounterId}/start-treatment`, { method: 'POST' }),

  triage: async (data: any) => {
    return request('/emergency/triage', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  getBoard: async () => {
    return request('/emergency/board');
  },

  logResuscitation: async (encounterId: string, data: any) => {
    return request('/emergency/encounters/' + encounterId + '/resuscitation', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },

  disposition: async (encounterId: string, data: any) => {
    return request('/emergency/encounters/' + encounterId + '/disposition', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ==========================================
// BILLING API
// ==========================================

export const billingApi = {
  getSummary: async (params?: { from?: string; to?: string; branchId?: string }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/billing/summary' + (qs ? '?' + qs : ''));
  },
  getTariffs: async () => {
    return request('/billing/tariffs');
  },
  getCharges: async () => {
    return request('/billing/charges');
  },
  getBills: async (params?: { patientId?: string; status?: string; billType?: string; page?: number; limit?: number }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/billing/bills' + (qs ? '?' + qs : ''));
  },
  getBill: async (id: string) => {
    return request('/billing/bills/' + id);
  },
  createBill: async (data: any) => {
    return request('/billing/bills', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  addItem: async (billId: string, item: any) => {
    return request('/billing/bills/' + billId + '/items', {
      method: 'POST',
      body: JSON.stringify(item),
    });
  },
  finalizeBill: async (billId: string) => {
    return request('/billing/bills/' + billId + '/finalize', {
      method: 'POST',
    });
  },
  cancelBill: async (billId: string, reason?: string) => {
    return request('/billing/bills/' + billId + '/cancel', {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  processPayment: async (billId: string, payment: any, idempotencyKey?: string) => {
    return request('/billing/bills/' + billId + '/payments', {
      method: 'POST',
      headers: idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : undefined,
      body: JSON.stringify(payment),
    });
  },
  refundPayment: async (paymentId: string, data: any) => {
    return request('/billing/payments/' + paymentId + '/refund', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getRefunds: async () => {
    return request('/billing/refunds');
  },
  getAdvances: async (patientId?: string) => {
    const qs = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
    return request('/billing/advances' + qs);
  },
  createAdvance: async (data: any) => {
    return request('/billing/advances', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  applyAdvance: async (billId: string, amount?: number) => {
    return request('/billing/bills/' + billId + '/apply-advance', {
      method: 'POST',
      body: JSON.stringify(amount ? { amount } : {}),
    });
  },
  getAdmissionClearance: async (admissionId: string) => {
    return request('/billing/clearance/admission/' + admissionId);
  },
  payOnline: async (billId: string, amount?: number) => {
    return request('/billing/bills/' + billId + '/pay-online', {
      method: 'POST',
      body: JSON.stringify(amount ? { amount } : {}),
    });
  },
  verifyOnlinePayment: async (
    billId: string,
    data: { orderId: string; paymentId: string; signature: string }
  ) => {
    return request('/billing/bills/' + billId + '/pay-online/verify', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getPayments: async (params?: { from?: string; to?: string }) => {
    const query = new URLSearchParams();
    if (params?.from) query.set('from', params.from);
    if (params?.to) query.set('to', params.to);
    const qs = query.toString();
    return request(`/billing/payments${qs ? `?${qs}` : ''}`);
  },
  getInvoicePdfUrl: (billId: string) => {
    return `${API_BASE}/billing/bills/${billId}/invoice-pdf`;
  },
  getReceiptPdfUrl: (paymentId: string) => {
    return `${API_BASE}/billing/payments/${paymentId}/receipt-pdf`;
  },
  downloadInvoicePdf: async (billId: string, filename?: string) => {
    return patientsApi.downloadDocument(
      `/billing/bills/${billId}/invoice-pdf?download=1`,
      filename || `Invoice-${billId}.pdf`,
      false
    );
  },
  downloadReceiptPdf: async (paymentId: string, filename?: string) => {
    return patientsApi.downloadDocument(
      `/billing/payments/${paymentId}/receipt-pdf?download=1`,
      filename || `Receipt-${paymentId}.pdf`,
      false
    );
  },
  getCurrentShift: async () => {
    return request('/billing/cashier/shifts/current');
  },
  startShift: async (data: any) => {
    return request('/billing/cashier/shifts/open', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  closeShift: async (data: any) => {
    return request('/billing/cashier/shifts/close', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  reverseBillItem: async (billId: string, itemId: string, reason: string) => {
    return request(`/billing/bills/${billId}/items/${itemId}/reverse`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  applyDiscount: async (
    billId: string,
    data: { discountType: 'FIXED' | 'PERCENTAGE'; value: number; category: string; reason: string; approvedBy?: string }
  ) => {
    return request(`/billing/bills/${billId}/apply-discount`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  issueCreditNote: async (billId: string, data: { amount: number; reason: string; category?: string }) => {
    return request(`/billing/bills/${billId}/credit-notes`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getCreditNotes: async (params?: { billId?: string; patientId?: string }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/billing/credit-notes' + (qs ? '?' + qs : ''));
  },
  consolidateAdmissionBills: async (admissionId: string) => {
    return request(`/billing/bills/consolidate-admission/${admissionId}`, { method: 'POST' });
  },
  allocatePayment: async (data: {
    patientId: string;
    amount: number;
    paymentMethod: string;
    transactionRef?: string;
    allocations: Array<{ billId: string; amount: number }>;
  }) => {
    return request('/billing/payments/allocate', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getPatientAccount: async (patientId: string) => {
    return request(`/billing/patients/${patientId}/account`);
  },
  updateTariff: async (tariffId: string, data: any) => {
    return request(`/billing/tariffs/${tariffId}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  getPackages: async () => {
    return request('/billing/packages');
  },
  savePackage: async (data: any) => {
    return request('/billing/packages', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ==========================================
// INSURANCE API
// ==========================================

export const insuranceApi = {
  getProviders: async () => {
    return request('/insurance/providers');
  },
  createProvider: async (data: any) => {
    return request('/insurance/providers', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getTpas: async () => {
    return request('/insurance/tpas');
  },
  createTpa: async (data: any) => {
    return request('/insurance/tpas', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getPatientPolicies: async (patientId: string) => {
    return request('/insurance/patients/' + patientId + '/policies');
  },
  addPatientPolicy: async (patientId: string, data: any) => {
    return request('/insurance/patients/' + patientId + '/policies', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  submitPreAuth: async (data: any) => {
    return request('/insurance/pre-auth', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getPreAuths: async (params?: { patientId?: string; status?: string }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/insurance/pre-auth' + (qs ? '?' + qs : ''));
  },
  updatePreAuthStatus: async (id: string, data: { status: string; approvedAmount?: number; remarks?: string }) => {
    return request(`/insurance/pre-auth/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  getClaims: async (params?: { status?: string; providerId?: string; search?: string; page?: number; limit?: number }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/insurance/claims' + (qs ? '?' + qs : ''));
  },
  getClaim: async (id: string) => {
    return request('/insurance/claims/' + id);
  },
  getClaimAudit: async (id: string) => {
    return request(`/insurance/claims/${id}/audit`);
  },
  createClaim: async (data: any) => {
    return request('/insurance/claims', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  adjudicateClaim: async (
    claimId: string,
    data: { status: string; approvedAmount?: number; patientResponsibility?: number; remarks?: string }
  ) => {
    return request(`/insurance/claims/${claimId}/adjudicate`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  settleClaim: async (claimId: string, data: any) => {
    return request('/insurance/claims/' + claimId + '/settle', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
};

// ==========================================
// LABORATORY API
// ==========================================

export const laboratoryApi = {
  uploadReport: async (sampleId: string, formData: FormData) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const token =
      (typeof window !== 'undefined' &&
        (localStorage.getItem('hms_access_token') || sessionStorage.getItem('hms_access_token'))) ||
      '';
    const res = await fetch(`${base}/laboratory/samples/${encodeURIComponent(sampleId)}/upload-report`, {
      method: 'POST',
      credentials: 'include',
      headers: {
        'X-Requested-With': 'XMLHttpRequest',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: formData,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to upload lab report');
    return json;
  },
  getStats: async (signal?: AbortSignal) => {
    return request('/laboratory/stats', signal ? { signal } : {});
  },
  getWorklist: async (params?: any, signal?: AbortSignal) => {
    let qs = '';
    if (typeof params === 'string') {
      qs = '?status=' + params;
    } else if (params) {
      const searchParams = new URLSearchParams();
      if (params.status) searchParams.set('status', params.status);
      if (params.page) searchParams.set('page', String(params.page));
      if (params.limit) searchParams.set('limit', String(params.limit));
      if (params.search) searchParams.set('search', params.search);
      if (params.priority) searchParams.set('priority', params.priority);
      const str = searchParams.toString();
      if (str) qs = '?' + str;
    }
    return request('/laboratory/worklist' + qs, signal ? { signal } : {});
  },
  createOrder: async (data: any) => {
    return request('/laboratory/orders', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  collectSample: async (data: any) => {
    return request('/laboratory/samples/collect', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getSamples: async (status?: string) => {
    const qs = status ? '?status=' + status : '';
    return request('/laboratory/samples' + qs);
  },
  enterResults: async (sampleId: string, results: any[]) => {
    return request('/laboratory/samples/' + sampleId + '/results', {
      method: 'POST',
      body: JSON.stringify({ results }),
    });
  },
  validateSample: async (sampleId: string) => {
    return request('/laboratory/samples/' + sampleId + '/validate', {
      method: 'POST',
    });
  },
  getCatalogCategories: async () => request('/laboratory/catalog/categories'),
  createCatalogCategory: async (data: any) =>
    request('/laboratory/catalog/categories', { method: 'POST', body: JSON.stringify(data) }),
  getCatalogServices: async () => request('/laboratory/catalog/services'),
  createCatalogService: async (data: any) =>
    request('/laboratory/catalog/services', { method: 'POST', body: JSON.stringify(data) }),
  updateCatalogService: async (id: string, data: any) =>
    request('/laboratory/catalog/services/' + id, { method: 'PUT', body: JSON.stringify(data) }),
  deleteCatalogService: async (id: string) =>
    request('/laboratory/catalog/services/' + id, { method: 'DELETE' }),
  getCriticalResults: async () => {
    return request('/laboratory/critical-results');
  },
  acknowledgeCritical: async (criticalId: string, data: any) => {
    return request('/laboratory/critical-results/' + criticalId + '/acknowledge', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  reviewSample: async (sampleId: string, notes?: string) => {
    return request('/laboratory/samples/' + sampleId + '/review', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  },
  getReportPdfUrl: (sampleId: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    return `${base}/laboratory/samples/${sampleId}/report-pdf`;
  },
  getPublicReportLink: async (sampleId: string) => {
    return request(`/laboratory/samples/${sampleId}/public-link`);
  },
  downloadReportPdf: async (sampleId: string, filename?: string) => {
    return patientsApi.downloadDocument(
      `/laboratory/samples/${sampleId}/report-pdf`,
      filename || `LabReport-${sampleId}.pdf`,
      true
    );
  },
  printReportPdf: async (sampleId: string, title?: string) => {
    return patientsApi.printDocument(
      `/laboratory/samples/${sampleId}/report-pdf`,
      title || `Lab Report - ${sampleId}`
    );
  },
  rejectSample: async (sampleId: string, reason: string) => {
    return request(`/laboratory/samples/${sampleId}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    });
  },
  amendResult: async (sampleId: string, resultId: string, data: { value: string; flag?: string; reason: string }) => {
    return request(`/laboratory/samples/${sampleId}/results/${resultId}/amend`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  getQcRecords: async () => request('/laboratory/qc-records'),
  createQcRecord: async (data: any) =>
    request('/laboratory/qc-records', { method: 'POST', body: JSON.stringify(data) }),
};

// ==========================================
// RADIOLOGY API
// ==========================================

export const radiologyApi = {
  getWorklist: async (params?: { modality?: string; status?: string; page?: number; limit?: number }) => {
    const searchParams = new URLSearchParams(toCleanParams(params));
    const qs = searchParams.toString();
    return request('/radiology/worklist' + (qs ? '?' + qs : ''));
  },
  createOrder: async (data: any) => {
    return request('/radiology/orders', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  performStudy: async (studyId: string) => {
    return request('/radiology/studies/' + studyId + '/perform', {
      method: 'POST',
    });
  },
  scheduleStudy: async (studyId: string, data: { scheduledTime: string; notes?: string }) => {
    return request('/radiology/studies/' + studyId + '/schedule', {
      method: 'PATCH',
      body: JSON.stringify(data),
    });
  },
  reportStudy: async (studyId: string, data: any) => {
    return request('/radiology/studies/' + studyId + '/report', {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  verifyStudy: async (studyId: string) => {
    return request('/radiology/studies/' + studyId + '/verify', {
      method: 'POST',
    });
  },
  getPacsUrl: async (studyId: string) => {
    return request('/radiology/studies/' + studyId + '/pacs-url');
  },
  getStudyImages: async (studyId: string) => request('/radiology/studies/' + studyId + '/images'),
  deleteStudyImage: async (studyId: string, imageId: string) =>
    request('/radiology/studies/' + studyId + '/images/' + imageId, { method: 'DELETE' }),
  uploadStudyImage: async (studyId: string, file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const token = getStoredToken();
    const res = await fetch(
      (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1') + '/radiology/studies/' + studyId + '/images',
      {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
        body: formData,
      }
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Image upload failed');
    return json;
  },
  fetchImageObjectUrl: async (fileKey: string) => {
    const token = getStoredToken();
    const res = await fetch(
      (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1') +
        '/platform/files/download/' +
        encodeURIComponent(fileKey),
      { credentials: 'include', headers: token ? { Authorization: 'Bearer ' + token } : {} }
    );
    if (!res.ok) throw new Error('Failed to load image');
    const blob = await res.blob();
    return URL.createObjectURL(blob);
  },
  reviewStudy: async (studyId: string, notes?: string) => {
    return request('/radiology/studies/' + studyId + '/review', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    });
  },
  amendReport: async (studyId: string, data: { findings: string; impression: string; reason: string }) => {
    return request(`/radiology/studies/${studyId}/report/amend`, {
      method: 'POST',
      body: JSON.stringify(data),
    });
  },
  getStats: async () => request('/radiology/stats'),
};

// ==========================================
// IPD (INPATIENT) API
// ==========================================

export const ipdApi = {
  getWards: async () => request('/ipd/wards'),
  createWard: async (data: any) => request('/ipd/wards', { method: 'POST', body: JSON.stringify(data) }),
  getBeds: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ipd/beds' + (qs ? '?' + qs : ''));
  },
  createBed: async (data: any) => request('/ipd/beds', { method: 'POST', body: JSON.stringify(data) }),
  getBedBoard: async () => request('/ipd/bed-board'),
  updateBedStatus: async (bedId: string, status: string) =>
    request('/ipd/beds/' + bedId + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getAdmissions: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ipd/admissions' + (qs ? '?' + qs : ''));
  },
  getAdmission: async (id: string) => request('/ipd/admissions/' + id),
  createAdmission: async (data: any) =>
    request('/ipd/admissions', { method: 'POST', body: JSON.stringify(data) }),
  allocateBed: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/allocate-bed', { method: 'POST', body: JSON.stringify(data) }),
  getNursingAssessments: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/nursing-assessments'),
  createNursingAssessment: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/nursing-assessments', { method: 'POST', body: JSON.stringify(data) }),
  getNursingWorklist: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ipd/nursing-worklist' + (qs ? '?' + qs : ''));
  },
  createNursingNote: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/nursing-notes', { method: 'POST', body: JSON.stringify(data) }),
  getIntakeOutput: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/intake-output'),
  createIntakeOutput: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/intake-output', { method: 'POST', body: JSON.stringify(data) }),
  getRounds: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/rounds'),
  createRound: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/rounds', { method: 'POST', body: JSON.stringify(data) }),
  getMedicationOrders: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/medication-orders'),
  createMedicationOrder: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/medication-orders', { method: 'POST', body: JSON.stringify(data) }),
  getMar: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/mar'),
  administerMar: async (orderId: string, data: any) =>
    request('/ipd/mar/' + orderId + '/administer', { method: 'POST', body: JSON.stringify(data) }),
  stopMedicationOrder: async (orderId: string, reason: string) =>
    request('/ipd/medication-orders/' + orderId + '/discontinue', { method: 'POST', body: JSON.stringify({ reason }) }),
  requestNextDoses: async (orderId: string, doses?: number) =>
    request('/ipd/medication-orders/' + orderId + '/next-doses', { method: 'POST', body: JSON.stringify({ doses }) }),
  transfer: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/transfer', { method: 'POST', body: JSON.stringify(data) }),
  getDischargeSummary: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/discharge-summary'),
  saveDischargeSummary: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/discharge-summary', { method: 'POST', body: JSON.stringify(data) }),
  getBillingClearance: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/billing-clearance'),
  dischargePatient: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/discharge', { method: 'POST' }),
  cancelAdmission: async (admissionId: string, reason: string) =>
    request('/ipd/admissions/' + admissionId + '/cancel', { method: 'POST', body: JSON.stringify({ reason }) }),
  importOpdPrescriptions: async (admissionId: string, data?: { allowDuplicateTherapy?: boolean }) =>
    request('/ipd/admissions/' + admissionId + '/import-opd-prescriptions', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),
  previewOpdPrescriptions: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/opd-prescriptions-preview'),
  getCarePlans: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/care-plans'),
  createCarePlan: async (
    admissionId: string,
    data: {
      problem: string;
      goal: string;
      assignedToId?: string;
      targetDate?: string;
      items?: Array<{ intervention: string; frequency: string }>;
    }
  ) =>
    request('/ipd/admissions/' + admissionId + '/care-plans', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCarePlanItem: async (
    planId: string,
    itemId: string,
    status: 'PENDING' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED'
  ) =>
    request('/ipd/care-plans/' + planId + '/items/' + itemId, {
      method: 'PATCH',
      body: JSON.stringify({ status }),
    }),
  getDischargePlan: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/discharge-plan'),
  saveDischargePlan: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/discharge-plan', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getNurseAssignments: async (admissionId: string) =>
    request('/ipd/admissions/' + admissionId + '/nurse-assignments'),
  assignNurse: async (admissionId: string, data: any) =>
    request('/ipd/admissions/' + admissionId + '/nurse-assignments', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// ==========================================
// ICU API
// ==========================================

// ==========================================
// OT (OPERATING THEATRE) API
// ==========================================

export const otApi = {
  getTheatres: async () => request('/ot/theatres'),
  getDoctors: async () => request('/ot/doctors'),
  createTheatre: async (data: any) =>
    request('/ot/theatres', { method: 'POST', body: JSON.stringify(data) }),
  updateTheatreStatus: async (id: string, status: string) =>
    request('/ot/theatres/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getRequests: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ot/requests' + (qs ? '?' + qs : ''));
  },
  createRequest: async (data: any) =>
    request('/ot/requests', { method: 'POST', body: JSON.stringify(data) }),
  getSchedules: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ot/schedules' + (qs ? '?' + qs : ''));
  },
  createSchedule: async (data: any) =>
    request('/ot/schedules', { method: 'POST', body: JSON.stringify(data) }),
  updateScheduleStatus: async (id: string, status: string) =>
    request('/ot/schedules/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  addTeamMember: async (scheduleId: string, data: any) =>
    request('/ot/schedules/' + scheduleId + '/team', { method: 'POST', body: JSON.stringify(data) }),
  removeTeamMember: async (scheduleId: string, memberId: string) =>
    request('/ot/schedules/' + scheduleId + '/team/' + memberId, { method: 'DELETE' }),
  submitWhoChecklist: async (scheduleId: string, data: any) =>
    request('/ot/schedules/' + scheduleId + '/who-checklist', { method: 'POST', body: JSON.stringify(data) }),
  addProcedureNote: async (scheduleId: string, data: any) =>
    request('/ot/schedules/' + scheduleId + '/notes', { method: 'POST', body: JSON.stringify(data) }),
  addImplant: async (scheduleId: string, data: any) =>
    request('/ot/schedules/' + scheduleId + '/implants', { method: 'POST', body: JSON.stringify(data) }),
  getAnaesthesiaRecord: async (scheduleId: string) =>
    request('/ot/schedules/' + scheduleId + '/anaesthesia'),
  saveAnaesthesiaRecord: async (scheduleId: string, data: any) =>
    request('/ot/schedules/' + scheduleId + '/anaesthesia', { method: 'POST', body: JSON.stringify(data) }),
};

// ==========================================
// BLOOD BANK API
// ==========================================

export const bloodBankApi = {
  getDonors: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/bloodbank/donors' + (qs ? '?' + qs : ''));
  },
  createDonor: async (data: any) =>
    request('/bloodbank/donors', { method: 'POST', body: JSON.stringify(data) }),
  getDonations: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/bloodbank/donations' + (qs ? '?' + qs : ''));
  },
  recordDonation: async (data: any) =>
    request('/bloodbank/donations', { method: 'POST', body: JSON.stringify(data) }),
  processDonation: async (id: string, data: any) =>
    request('/bloodbank/donations/' + id + '/process', { method: 'POST', body: JSON.stringify(data) }),
  getComponents: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/bloodbank/components' + (qs ? '?' + qs : ''));
  },
  getInventorySummary: async () => request('/bloodbank/inventory-summary'),
  crossmatchCheck: async (data: any) =>
    request('/bloodbank/crossmatch-check', { method: 'POST', body: JSON.stringify(data) }),
  issueBlood: async (data: any) =>
    request('/bloodbank/issues', { method: 'POST', body: JSON.stringify(data) }),
  updateTransfusion: async (issueId: string, transfusionStatus: string, reactionNotes?: string) =>
    request('/bloodbank/issues/' + issueId + '/transfusion', {
      method: 'PATCH',
      body: JSON.stringify({ transfusionStatus, reactionNotes }),
    }),
  updateComponentStatus: async (componentId: string, status: string, reason: string) =>
    request(`/bloodbank/components/${componentId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, reason }),
    }),
  getIssues: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/bloodbank/issues' + (qs ? '?' + qs : ''));
  },
};

// ==========================================
// CSSD API
// ==========================================

export const cssdApi = {
  getCycles: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/cssd/cycles' + (qs ? '?' + qs : ''));
  },
  getCycle: async (id: string) => request('/cssd/cycles/' + id),
  createCycle: async (data: any) =>
    request('/cssd/cycles', { method: 'POST', body: JSON.stringify(data) }),
  completeCycle: async (id: string, data: any) =>
    request('/cssd/cycles/' + id + '/complete', { method: 'POST', body: JSON.stringify(data) }),
  getStats: async () => request('/cssd/stats'),
  getTrays: async () => request('/cssd/trays'),
  saveTray: async (data: any) => request('/cssd/trays', { method: 'POST', body: JSON.stringify(data) }),
  issueTrayFromCycle: async (cycleId: string, data: { trayCode: string; departmentId?: string; notes?: string }) =>
    request(`/cssd/cycles/${cycleId}/issue-tray`, { method: 'POST', body: JSON.stringify(data) }),
  returnTray: async (code: string) => request(`/cssd/trays/${code}/return`, { method: 'POST' }),
};

// ==========================================
// DIETARY API
// ==========================================

export const dietaryApi = {
  getDietTypes: async () => request('/dietary/diet-types'),
  createDietType: async (data: any) =>
    request('/dietary/diet-types', { method: 'POST', body: JSON.stringify(data) }),
  getOrders: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/dietary/orders' + (qs ? '?' + qs : ''));
  },
  createOrder: async (data: any) =>
    request('/dietary/orders', { method: 'POST', body: JSON.stringify(data) }),
  updateOrderStatus: async (id: string, status: string) =>
    request('/dietary/orders/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getKitchenWorklist: async () => request('/dietary/kitchen-worklist'),
};

// ==========================================
// HOUSEKEEPING API
// ==========================================

export const housekeepingApi = {
  getTasks: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/housekeeping/tasks' + (qs ? '?' + qs : ''));
  },
  createTask: async (data: any) =>
    request('/housekeeping/tasks', { method: 'POST', body: JSON.stringify(data) }),
  assignTask: async (id: string, assignedToId: string) =>
    request('/housekeeping/tasks/' + id + '/assign', { method: 'PATCH', body: JSON.stringify({ assignedToId }) }),
  startTask: async (id: string) =>
    request('/housekeeping/tasks/' + id + '/start', { method: 'PATCH' }),
  completeTask: async (id: string) =>
    request('/housekeeping/tasks/' + id + '/complete', { method: 'PATCH' }),
  verifyTask: async (id: string) =>
    request('/housekeeping/tasks/' + id + '/verify', { method: 'PATCH' }),
  getStats: async () => request('/housekeeping/stats'),
};

// ==========================================
// AMBULANCE API
// ==========================================

export const ambulanceApi = {
  getAmbulances: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ambulance/ambulances' + (qs ? '?' + qs : ''));
  },
  createAmbulance: async (data: any) =>
    request('/ambulance/ambulances', { method: 'POST', body: JSON.stringify(data) }),
  updateAmbulanceStatus: async (id: string, status: string) =>
    request('/ambulance/ambulances/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getTrips: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/ambulance/trips' + (qs ? '?' + qs : ''));
  },
  dispatchTrip: async (data: any) =>
    request('/ambulance/trips', { method: 'POST', body: JSON.stringify(data) }),
  updateTripStatus: async (id: string, status: string) =>
    request('/ambulance/trips/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getStats: async () => request('/ambulance/stats'),
};

// ==========================================
// PROCUREMENT API
// ==========================================

export const procurementApi = {
  getSuppliers: async () => request('/procurement/suppliers'),
  createSupplier: async (data: any) =>
    request('/procurement/suppliers', { method: 'POST', body: JSON.stringify(data) }),
  updateSupplier: async (id: string, data: any) =>
    request('/procurement/suppliers/' + id, { method: 'PATCH', body: JSON.stringify(data) }),
  getRequests: async () => request('/procurement/requests'),
  createRequest: async (data: any) =>
    request('/procurement/requests', { method: 'POST', body: JSON.stringify(data) }),
  approveRequest: async (id: string, data: any) =>
    request('/procurement/requests/' + id + '/approve', { method: 'PATCH', body: JSON.stringify(data) }),
  getOrders: async () => request('/procurement/orders'),
  createOrder: async (data: any) =>
    request('/procurement/orders', { method: 'POST', body: JSON.stringify(data) }),
  cancelOrder: async (id: string) =>
    request('/procurement/orders/' + id + '/cancel', { method: 'POST' }),
  getGoodsReceipts: async () => request('/procurement/goods-receipts'),
  createGoodsReceipt: async (data: any) =>
    request('/procurement/goods-receipts', { method: 'POST', body: JSON.stringify(data) }),
  getMatchSummary: async (poId: string) => request('/procurement/match-summary/' + poId),
  rejectRequest: async (id: string, reason: string) =>
    request(`/procurement/requests/${id}/reject`, { method: 'POST', body: JSON.stringify({ reason }) }),
  getReturns: async () => request('/procurement/returns'),
  createReturn: async (data: any) =>
    request('/procurement/returns', { method: 'POST', body: JSON.stringify(data) }),
  approveReturn: async (id: string) =>
    request(`/procurement/returns/${id}/approve`, { method: 'PATCH' }),
};

// ==========================================
// HR & WORKFORCE API
// ==========================================

export const hrApi = {
  getEmployees: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/hr/employees' + (qs ? '?' + qs : ''));
  },
  createEmployee: async (data: any) =>
    request('/hr/employees', { method: 'POST', body: JSON.stringify(data) }),
  syncEmployeesFromStaff: async () =>
    request<{ createdCount: number; totalStaff: number }>('/hr/employees/sync-from-staff', { method: 'POST' }),
  getEmployee: async (id: string) => request('/hr/employees/' + id),
  addCredential: async (employeeId: string, data: any) =>
    request('/hr/employees/' + employeeId + '/credentials', { method: 'POST', body: JSON.stringify(data) }),
  getExpiringCredentials: async () => request('/hr/compliance/expiring-credentials'),
  getCredentials: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/hr/compliance/expiring-credentials' + qs);
  },
  recordAttendance: async (data: any) =>
    request('/hr/attendance', { method: 'POST', body: JSON.stringify(data) }),
  getAttendance: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/hr/attendance' + qs);
  },
  logAttendance: async (data: any) =>
    request('/hr/attendance', { method: 'POST', body: JSON.stringify(data) }),
  submitLeave: async (data: any) =>
    request('/hr/leaves', { method: 'POST', body: JSON.stringify(data) }),
  getLeaveRequests: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/hr/leaves' + qs);
  },
  approveLeave: async (id: string, approved: boolean) =>
    request('/hr/leaves/' + id + '/approve', { method: 'PATCH', body: JSON.stringify({ approved }) }),
  reviewLeave: async (id: string, data: any) =>
    request('/hr/leaves/' + id, { method: 'PATCH', body: JSON.stringify(data) }),
  runPayroll: async (data: any) =>
    request('/hr/payroll/run', { method: 'POST', body: JSON.stringify(data) }),
  getPayrollPeriods: async () => request('/hr/payroll/periods'),
  getPayslips: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/hr/payroll/payslips' + qs);
  },
  updateEmployee: async (id: string, data: any) =>
    request('/hr/employees/' + id, { method: 'PUT', body: JSON.stringify(data) }),
  updateEmployeeStatus: async (id: string, status: string, reason?: string) =>
    request('/hr/employees/' + id + '/status', { method: 'PATCH', body: JSON.stringify({ status, reason }) }),
  getSalaryStructure: async (employeeId: string) =>
    request('/hr/employees/' + employeeId + '/salary-structure'),
  saveSalaryStructure: async (employeeId: string, data: any) =>
    request('/hr/employees/' + employeeId + '/salary-structure', { method: 'PUT', body: JSON.stringify(data) }),
  approvePayrollPeriod: async (periodId: string) =>
    request('/hr/payroll/periods/' + periodId + '/approve', { method: 'POST' }),
  payPayrollPeriod: async (periodId: string, paymentRef?: string) =>
    request('/hr/payroll/periods/' + periodId + '/pay', { method: 'POST', body: JSON.stringify({ paymentRef }) }),
  checkIn: async (employeeId: string) =>
    request('/hr/attendance/check-in', { method: 'POST', body: JSON.stringify({ employeeId }) }),
  checkOut: async (employeeId: string) =>
    request('/hr/attendance/check-out', { method: 'POST', body: JSON.stringify({ employeeId }) }),
  correctAttendance: async (id: string, data: any) =>
    request('/hr/attendance/' + id + '/correct', { method: 'PATCH', body: JSON.stringify(data) }),
  cancelLeave: async (id: string) =>
    request('/hr/leaves/' + id + '/cancel', { method: 'POST' }),
  getLeaveBalances: async (employeeId?: string) =>
    request('/hr/leaves/balances' + (employeeId ? `?employeeId=${encodeURIComponent(employeeId)}` : '')),
  getShifts: async () => request('/hr/shifts'),
  saveShift: async (data: any) => request('/hr/shifts', { method: 'POST', body: JSON.stringify(data) }),
  getRosters: async () => request('/hr/rosters'),
  createRoster: async (data: any) => request('/hr/rosters', { method: 'POST', body: JSON.stringify(data) }),
  getAdvancesReimbursements: async () => request('/hr/advances-reimbursements'),
  createAdvanceReimbursement: async (data: any) =>
    request('/hr/advances-reimbursements', { method: 'POST', body: JSON.stringify(data) }),
  approveAdvanceReimbursement: async (id: string, status = 'APPROVED') =>
    request('/hr/advances-reimbursements/' + id + '/approve', { method: 'PATCH', body: JSON.stringify({ status }) }),
  getDashboard: async () => request('/hr/dashboard'),
};

// ==========================================
// FINANCE & GENERAL LEDGER API
// ==========================================

export const financeApi = {
  getAccounts: async () => request('/finance/accounts'),
  createAccount: async (data: any) =>
    request('/finance/accounts', { method: 'POST', body: JSON.stringify(data) }),
  getJournals: async () => request('/finance/journals'),
  createJournal: async (data: any) =>
    request('/finance/journals', { method: 'POST', body: JSON.stringify(data) }),
  postJournal: async (data: any) =>
    request('/finance/journals', { method: 'POST', body: JSON.stringify(data) }),
  getTrialBalance: async () => request('/finance/trial-balance'),
  getApArSummary: async () => request('/finance/ap-ar-summary'),
  getAgingSummary: async () => request('/finance/ap-ar-summary'),
  getReconciliation: async (params?: { from?: string; to?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/finance/reconciliation' + (qs === '?' ? '' : qs));
  },
  getReportsSummary: async (params?: { from?: string; to?: string; branchId?: string; category?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/finance/reports/summary' + (qs === '?' ? '' : qs));
  },
};

// ==========================================
// ASSET MANAGEMENT & CMMS API
// ==========================================

export const assetsApi = {
  getAssets: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/assets/assets' + (qs ? '?' + qs : ''));
  },
  createAsset: async (data: any) =>
    request('/assets/assets', { method: 'POST', body: JSON.stringify(data) }),
  getAsset: async (id: string) => request('/assets/assets/' + id),
  getTasks: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/assets/tasks' + (qs ? '?' + qs : ''));
  },
  getMaintenanceTasks: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/assets/tasks' + qs);
  },
  createTask: async (data: any) =>
    request('/assets/tasks', { method: 'POST', body: JSON.stringify(data) }),
  createMaintenanceTask: async (data: any) =>
    request('/assets/tasks', { method: 'POST', body: JSON.stringify(data) }),
  reportBreakdown: async (data: any) =>
    request('/assets/breakdown', { method: 'POST', body: JSON.stringify(data) }),
  assignTask: async (id: string, assignedToId: string) =>
    request('/assets/tasks/' + id + '/assign', { method: 'PATCH', body: JSON.stringify({ assignedToId }) }),
  completeTask: async (id: string, data: any) =>
    request('/assets/tasks/' + id + '/complete', { method: 'PATCH', body: JSON.stringify(data) }),
  completeMaintenanceTask: async (id: string, data: any) =>
    request('/assets/tasks/' + id + '/complete', { method: 'PATCH', body: JSON.stringify(data) }),
  transferAsset: async (id: string, data: { locationId?: string; assignedToId?: string; reason?: string }) =>
    request('/assets/' + id + '/transfer', { method: 'POST', body: JSON.stringify(data) }),
  disposeAsset: async (id: string, reason: string) =>
    request('/assets/' + id + '/dispose', { method: 'POST', body: JSON.stringify({ reason }) }),
};

// ==========================================
// CRM & PATIENT FEEDBACK API
// ==========================================

export const crmApi = {
  getFeedbacks: async (params?: any) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/crm/feedback' + (qs ? '?' + qs : ''));
  },
  getFeedback: async (params?: any) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/crm/feedback' + qs);
  },
  createFeedback: async (data: any) =>
    request('/crm/feedback', { method: 'POST', body: JSON.stringify(data) }),
  submitFeedback: async (data: any) =>
    request('/crm/feedback', { method: 'POST', body: JSON.stringify(data) }),
  updateStatus: async (id: string, data: any) =>
    request('/crm/feedback/' + id + '/status', { method: 'PATCH', body: JSON.stringify(data) }),
  updateFeedbackStatus: async (id: string, data: any) =>
    request('/crm/feedback/' + id + '/status', { method: 'PATCH', body: JSON.stringify(data) }),
  getEscalations: async () => request('/crm/escalations'),
  getAnalytics: async () => request('/crm/analytics'),
};



// ==========================================
// ANALYTICS & MIS API
// ==========================================

export const analyticsApi = {
  getKpis: async (params?: { from?: string; to?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/kpis' + (qs === '?' ? '' : qs));
  },
  getExecutive: async (params?: { from?: string; to?: string; departmentId?: string; branchId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/executive' + (qs === '?' ? '' : qs));
  },
  getDashboard: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/dashboard' + (qs === '?' ? '' : qs));
  },
  /** Role-aware "my work today" summary for staff logins. */
  getMyDay: async () =>
    request<{
      date: string;
      timeZone: string;
      isDoctor: boolean;
      roles: string[];
      sections: Array<{
        id: string;
        title: string;
        href: string;
        items: Array<{ label: string; value: number | string; href?: string; tone?: string }>;
      }>;
      /** Only for a doctor whose admin chose a doctor type */
      lists?: Array<{
        id: string;
        title: string;
        href: string;
        emptyText: string;
        total: number;
        rows: Array<{
          id: string;
          time?: string;
          title: string;
          detail: string;
          status: string;
          tone?: 'critical' | 'warning' | 'stable' | 'info';
          href?: string;
        }>;
      }>;
      upcomingAppointments: Array<{
        id: string;
        startTime: string;
        status: string;
        patientId?: string;
        patientName: string;
        mrn?: string;
        doctorName?: string;
      }>;
      lastUpdated: string;
    }>('/analytics/my-day'),
  getMisPack: async () => request('/analytics/mis-pack'),
  getTrends: async (days: number = 7, params?: { branchId?: string; departmentId?: string }) => {
    const qs = new URLSearchParams(toCleanParams({ days, ...(params || {}) })).toString();
    return request('/analytics/trends?' + qs);
  },
  getFinancial: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string; granularity?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/financial' + (qs === '?' ? '' : qs));
  },
  getPatients: async (params?: { from?: string; to?: string; departmentId?: string; branchId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/patients' + (qs === '?' ? '' : qs));
  },
  getOpd: async (params?: { from?: string; to?: string; departmentId?: string; branchId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/opd' + (qs === '?' ? '' : qs));
  },
  getIpd: async (params?: { from?: string; to?: string; departmentId?: string; branchId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/ipd' + (qs === '?' ? '' : qs));
  },
  getClinicalQuality: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/clinical-quality' + (qs === '?' ? '' : qs));
  },
  getDiagnosticsDetailed: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/diagnostics-detailed' + (qs === '?' ? '' : qs));
  },
  getSpecializedDepartments: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/specialized-departments' + (qs === '?' ? '' : qs));
  },
  getInventoryProcurement: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/inventory-procurement' + (qs === '?' ? '' : qs));
  },
  getHrAssets: async (params?: { from?: string; to?: string; branchId?: string; departmentId?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/hr-assets' + (qs === '?' ? '' : qs));
  },
  getForecasts: async (historyDays: number = 14, forecastDays: number = 7) =>
    request(`/analytics/forecasts?historyDays=${historyDays}&forecastDays=${forecastDays}`),
  getBillingSummaryReport: async (params?: { from?: string; to?: string }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/analytics/reports/billing-summary' + (qs === '?' ? '' : qs));
  },
  getInventorySummaryReport: async () => request('/analytics/reports/inventory-summary'),
  getPharmacySummaryReport: async () => request('/analytics/reports/pharmacy-summary'),
  getDiagnosticsSummaryReport: async () => request('/analytics/reports/diagnostics-summary'),
  getCustomReportRegistry: async () => request('/analytics/custom-reports/registry'),
  listCustomReports: async () => request('/analytics/custom-reports'),
  createCustomReport: async (data: any) =>
    request('/analytics/custom-reports', { method: 'POST', body: JSON.stringify(data) }),
  runAdhocCustomReport: async (data: any) =>
    request('/analytics/custom-reports/run', { method: 'POST', body: JSON.stringify(data) }),
  runSavedReport: async (id: string, body?: { page?: number; limit?: number }) =>
    request(`/analytics/custom-reports/${id}/run`, { method: 'POST', body: JSON.stringify(body || {}) }),
  deleteCustomReport: async (id: string) =>
    request(`/analytics/custom-reports/${id}`, { method: 'DELETE' }),
  listSchedules: async () => request('/analytics/schedules'),
  createSchedule: async (data: any) =>
    request('/analytics/schedules', { method: 'POST', body: JSON.stringify(data) }),
  runSchedule: async (id: string) =>
    request(`/analytics/schedules/${id}/run`, { method: 'POST', body: JSON.stringify({}) }),
  retryScheduleRun: async (runId: string) =>
    request(`/analytics/schedules/runs/${runId}/retry`, { method: 'POST', body: JSON.stringify({}) }),
  deleteSchedule: async (id: string) =>
    request(`/analytics/schedules/${id}`, { method: 'DELETE' }),
  exportReport: async (data: {
    reportType: string;
    format?: string;
    async?: boolean;
    from?: string;
    to?: string;
    departmentId?: string;
    branchId?: string;
  }) => {
    if ((data.format === 'csv' || data.format === 'xlsx' || data.format === 'pdf') && !data.async) {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      const res = await fetch(API_BASE + '/analytics/export', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
          ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
          ...(branchId ? { 'X-Branch-Id': branchId } : {}),
        },
        body: JSON.stringify(data),
      });
      if (!res.ok) throw new ApiClientError('Failed to export report', 'EXPORT_ERROR', res.status);
      const blob = await res.blob();
      return { success: true, data: { blob, filename: `${data.reportType.toLowerCase()}-${Date.now()}.${data.format}` } };
    }
    return request('/analytics/export', { method: 'POST', body: JSON.stringify(data) });
  },
};

// ==========================================
// INTEGRATIONS & INTEROPERABILITY API
// ==========================================


// ==========================================
// PLATFORM SERVICES API (FILES, NOTIFS, IMPORT, PRINT, JOBS)
// ==========================================

export const platformApi = {
  // Files
  getUploadUrl: async (data: { filename: string; mimeType: string; sizeBytes: number }) =>
    request('/platform/files/upload-url', { method: 'POST', body: JSON.stringify(data) }),
  uploadFileDirect: async (data: { filename: string; mimeType: string; content: string }) =>
    request('/platform/files/upload', { method: 'POST', body: JSON.stringify(data) }),
  getDownloadUrl: async (key: string) => request('/platform/files/download-url?key=' + encodeURIComponent(key)),

  // Notifications
  sendNotification: async (data: any) =>
    request('/platform/notifications/send', { method: 'POST', body: JSON.stringify(data) }),
  getNotifications: async (params?: { recipientId?: string; unreadOnly?: boolean }) => {
    const qs = params ? '?' + new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/platform/notifications' + qs);
  },
  getUnreadCount: async () => request('/platform/notifications/unread-count'),
  markNotificationRead: async (id: string) =>
    request('/platform/notifications/' + id + '/read', { method: 'PUT' }),
  getSimulatorOutbox: async () => request('/platform/notifications/simulator-outbox'),

  // CSV Import
  validateCsv: async (domain: string, csvContent: string) =>
    request('/platform/import/validate', { method: 'POST', body: JSON.stringify({ domain, csvContent }) }),
  commitCsv: async (domain: string, csvContent: string, hospitalId?: string) =>
    request('/platform/import/commit', { method: 'POST', body: JSON.stringify({ domain, csvContent, hospitalId }) }),

  // Print & PDF
  getPrintTemplates: async () => request('/platform/print/templates'),
  generatePdf: async (data: { template: string; hospitalName?: string; data: any; returnFormat?: string }) =>
    request('/platform/print/generate', { method: 'POST', body: JSON.stringify(data) }),

  // Worker Jobs
  enqueueJob: async (jobType: string, payload: any) =>
    request('/platform/jobs/enqueue', { method: 'POST', body: JSON.stringify({ jobType, payload }) }),
  getJobStatus: async (id: string) => request('/platform/jobs/' + id),
  listJobs: async () => request('/platform/jobs'),

  // Sidebar Badges (Real Database Metrics)
  getSidebarBadges: async () => request('/platform/sidebar-badges'),
  getIntegrationChannels: async () =>
    cachedGet('platform:integration-channels', () => request('/platform/integration-channels'), 60_000),
};

export const platformServiceApi = platformApi;

// ==========================================
// CORE USERS & HOSPITALS API
// ==========================================

export const userApi = {
  getUsers: async (
    branchId?: string,
    opts?: { search?: string; page?: number; limit?: number; sortBy?: string; sortOrder?: 'asc' | 'desc' }
  ) => {
    const params = new URLSearchParams();
    if (branchId && branchId !== 'all') params.set('branchId', branchId);
    if (opts?.search) params.set('search', opts.search);
    if (opts?.page) params.set('page', String(opts.page));
    if (opts?.limit) params.set('limit', String(opts.limit));
    if (opts?.sortBy) params.set('sortBy', opts.sortBy);
    if (opts?.sortOrder) params.set('sortOrder', opts.sortOrder);
    const qs = params.toString();
    return request('/users' + (qs ? '?' + qs : ''));
  },
  createUser: async (data: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    roleIds?: string[];
    branchId?: string;
    departmentId?: string;
    designation?: string;
    specialization?: string;
    licenseNumber?: string;
    consultationFee?: number | null;
    doctorType?: string;
    accessAreas?: string[];
  }) => request('/users', { method: 'POST', body: JSON.stringify(data) }),
  updateUser: async (id: string, data: {
    firstName?: string;
    lastName?: string;
    isActive?: boolean;
    roleIds?: string[];
    // Doctor details (role Doctor only)
    departmentId?: string;
    specialization?: string;
    licenseNumber?: string;
    consultationFee?: number | null;
    doctorType?: string;
    accessAreas?: string[];
  }) => request(`/users/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  updateUserStatus: async (id: string, isActive: boolean) =>
    request(`/users/${id}/status`, { method: 'PATCH', body: JSON.stringify({ isActive }) }),
  /** Hospital admin sets a new temporary password for a staff member (signs them out everywhere). */
  resetUserPassword: async (id: string, password: string) =>
    request(`/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify({ password }) }),
  /** For a staff member who lost their phone: turns their two-step login off. */
  resetUserMfa: async (id: string) => request(`/users/${id}/reset-mfa`, { method: 'POST', body: JSON.stringify({}) }),
};

export const hospitalsApi = {
  getHospitals: async () => request('/hospitals'),
  getCurrent: async () => request('/hospitals/current'),
  updateLegal: async (data: Record<string, any>) =>
    request('/hospitals/current/legal', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  uploadLegalDoc: async (file: File) => {
    const formData = new FormData();
    formData.append('file', file);
    const token = getStoredToken();
    const tenantId = getStoredTenantId();
    const branchId = getStoredBranchId();
    const headers: Record<string, string> = { 'X-Requested-With': 'XMLHttpRequest' };
    if (token) headers['Authorization'] = 'Bearer ' + token;
    if (tenantId) headers['X-Tenant-Id'] = tenantId;
    if (branchId) headers['X-Branch-Id'] = branchId;
    const res = await fetch(`${API_BASE}/hospitals/current/upload-doc`, {
      method: 'POST',
      credentials: 'include',
      headers,
      body: formData,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Document upload failed');
    return json;
  },
};

export const rolesApi = {
  getRoles: async () => request('/roles'),
  getTemplates: async () => request('/roles/templates'),
  createFromTemplate: async (templateKey: string, name?: string) =>
    request('/roles/from-template', { method: 'POST', body: JSON.stringify({ templateKey, name }) }),
  createRole: async (data: { name: string; description?: string; permissionIds?: string[] }) =>
    request('/roles', { method: 'POST', body: JSON.stringify(data) }),
  updateRole: async (id: string, data: { name?: string; description?: string; permissionIds?: string[] }) =>
    request(`/roles/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
  deleteRole: async (id: string) => request(`/roles/${id}`, { method: 'DELETE' }),
  assignRole: async (roleId: string, userId: string) =>
    request(`/roles/${roleId}/assign`, {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),
  unassignRole: async (roleId: string, userId: string) =>
    request(`/roles/${roleId}/assign/${userId}`, {
      method: 'DELETE',
    }),
};

export const permissionsApi = {
  getPermissions: async (category?: string) => {
    const qs = category ? `?category=${encodeURIComponent(category)}` : '';
    return request('/permissions' + qs);
  },
  getCategories: async () => request('/permissions/categories'),
};

export const branchesApi = {
  getBranches: async () => request('/branches'),
  getAllowedBranches: async () =>
    cachedGet(
      `branches:allowed:${getStoredTenantId() || 'default'}`,
      () => request('/branches/allowed'),
      30_000
    ),
  createBranch: async (data: { name: string; code: string; address?: string; contact?: string; hospitalId?: string }) => {
    invalidateClientGetCache('branches:');
    return request('/branches', { method: 'POST', body: JSON.stringify(data) });
  },
  updateBranch: async (id: string, data: { name?: string; address?: string; contact?: string; isActive?: boolean }) => {
    invalidateClientGetCache('branches:');
    return request(`/branches/${id}`, { method: 'PUT', body: JSON.stringify(data) });
  },
};

export const departmentsApi = {
  getDepartments: async (params?: { branchId?: string; includeInactive?: boolean }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/departments' + (qs ? '?' + qs : ''));
  },
  createDepartment: async (data: { name: string; code: string; type?: string; description?: string; branchId?: string }) =>
    request('/departments', { method: 'POST', body: JSON.stringify(data) }),
  updateDepartment: async (id: string, data: { name?: string; type?: string; description?: string; isActive?: boolean }) =>
    request(`/departments/${id}`, { method: 'PUT', body: JSON.stringify(data) }),
};

export const icuApi = {
  getFlowsheets: async (encounterId?: string) => {
    const qs = encounterId ? `?encounterId=${encodeURIComponent(encounterId)}` : '';
    return request('/icu/flowsheets' + qs);
  },
  createFlowsheet: async (data: Record<string, any>) =>
    request('/icu/flowsheets', { method: 'POST', body: JSON.stringify(data) }),
};

export const approvalsApi = {
  list: async (params?: { status?: string; type?: string; mine?: string }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/approvals' + (qs ? '?' + qs : ''));
  },
  submit: async (data: { type: string; entityId: string; amount?: number; reason: string; metadata?: Record<string, any> }) =>
    request('/approvals', { method: 'POST', body: JSON.stringify(data) }),
  decide: async (type: string, id: string, data: { decision: 'APPROVED' | 'REJECTED'; comments?: string }) =>
    request(`/approvals/${encodeURIComponent(type)}/${encodeURIComponent(id)}/decide`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// ==========================================
// TELEMEDICINE API
// ==========================================

export const telemedicineApi = {
  listSessions: async (params?: { status?: string; doctorId?: string; patientId?: string }) => {
    const qs = params
      ? new URLSearchParams(
          Object.entries(params).filter(([, v]) => v) as [string, string][]
        ).toString()
      : '';
    return request('/telemedicine' + (qs ? '?' + qs : ''));
  },
  getSession: async (id: string) => request('/telemedicine/' + id),
  createSession: async (data: { appointmentId: string; notes?: string }) =>
    request('/telemedicine', { method: 'POST', body: JSON.stringify(data) }),
  startSession: async (id: string) =>
    request(`/telemedicine/${id}/start`, { method: 'POST' }),
  syncCall: async (id: string, body: object, options?: { keepalive?: boolean }) =>
    request(`/telemedicine/${id}/call`, { method: 'POST', body: JSON.stringify(body), ...options }),
  endSession: async (id: string) =>
    request(`/telemedicine/${id}/end`, { method: 'POST' }),
  cancelSession: async (id: string) =>
    request(`/telemedicine/${id}/cancel`, { method: 'POST' }),
  rescheduleSession: async (id: string, data: { appointmentDate: string; startTime: string; endTime: string }) =>
    request(`/telemedicine/${id}/reschedule`, { method: 'POST', body: JSON.stringify(data) }),
  markNoShow: async (id: string) =>
    request(`/telemedicine/${id}/no-show`, { method: 'POST' }),

  // Public patient endpoints (join link, no login needed)
  getJoinInfo: async (token: string) => request(`/telemedicine/join/${token}`),
  giveConsent: async (token: string) =>
    request(`/telemedicine/join/${token}/consent`, { method: 'POST' }),
  markJoined: async (token: string) =>
    request(`/telemedicine/join/${token}/joined`, { method: 'POST' }),
  syncPatientCall: async (token: string, body: object, options?: { keepalive?: boolean }) =>
    request(`/telemedicine/join/${token}/call`, { method: 'POST', body: JSON.stringify(body), ...options }),
};

// ==========================================
// SETTINGS API (hospital customization)
// ==========================================

export const settingsApi = {
  /** Hospital name, address and contact details; readable by every signed-in staff member. */
  getHospitalProfile: async () => request('/settings/hospital-profile'),
  getSystemStatus: async () => request('/settings/system-status'),
  getSetupReadiness: async () => request('/settings/setup-readiness'),
  seedStarterMasters: async () => request('/settings/seed-starter-masters', { method: 'POST', body: JSON.stringify({}) }),
  getSettings: async (scope: 'hospital' | 'system' = 'hospital') => {
    return request(`/settings?scope=${scope}`);
  },
  getAuditLogs: async (params?: { action?: string; entity?: string; search?: string; limit?: number; page?: number; sortOrder?: 'asc' | 'desc' }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/platform/audit-logs' + (qs ? '?' + qs : ''));
  },
  getIntegrations: async () => {
    return request('/platform/integrations');
  },
  saveIntegration: async (id: string, config: Record<string, string>) => {
    return request(`/platform/integrations/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ config }),
    });
  },
  testIntegration: async (id: string) => {
    return request(`/platform/integrations/${id}/test`, {
      method: 'POST',
    });
  },
  updateSetting: async (
    key: string,
    value: string,
    scope: 'hospital' | 'system' = 'hospital'
  ) => {
    return request('/settings', {
      method: 'PUT',
      body: JSON.stringify({ scope, key, value }),
    });
  },
  updateSettings: async (
    values: Record<string, string>,
    scope: 'hospital' | 'system' = 'hospital'
  ) => {
    return request('/settings/bulk', {
      method: 'PUT',
      body: JSON.stringify({ scope, settings: values }),
    });
  },
};

// ==========================================
// PUBLIC FEEDBACK API (patient-facing, no login)
// ==========================================

export const publicReportApi = {
  getReport: async (sampleId: string, token?: string) =>
    request(`/laboratory/report/public/${encodeURIComponent(sampleId)}${token ? `?token=${encodeURIComponent(token)}` : ''}`),
};

export const publicFeedbackApi = {
  getInfo: async (patientId: string) => request(`/crm/feedback/public/${patientId}`),
  submit: async (data: {
    patientId: string;
    rating: number;
    category?: string;
    comments?: string;
  }) =>
    request('/crm/feedback/public', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

// ==========================================
// ATRIOWINGS PLATFORM SUPER ADMIN API
// ==========================================

export const platformAdminApi = {
  getOverview: async (params?: { organizationType?: string; status?: string }) => {
    const qs = params ? new URLSearchParams(toCleanParams(params)).toString() : '';
    return request('/platform-admin/overview' + (qs ? `?${qs}` : ''));
  },
  getHealth: async () => request('/platform-admin/health'),
  runQueueHealthProbe: async () =>
    request('/platform-admin/health/test-job', { method: 'POST', body: JSON.stringify({}) }),
  getModules: async () => request('/platform-admin/modules'),
  getCustomers: async (
    params?: {
      search?: string;
      organizationType?: string;
      status?: string;
      licenseStatus?: string;
      compact?: boolean;
      excludeTest?: boolean;
      page?: number;
      limit?: number;
    },
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/platform-admin/customers' + (qs ? `?${qs}` : ''), signal ? { signal, timeoutMs: 30_000 } : { timeoutMs: 30_000 });
  },
  getCustomer: async (tenantId: string) => request(`/platform-admin/customers/${tenantId}`),
  onboardCustomer: async (data: Record<string, any>) =>
    request('/platform-admin/customers/onboard', {
      method: 'POST',
      body: JSON.stringify(data),
      timeoutMs: 90_000,
    }),
  updateCustomer: async (tenantId: string, data: Record<string, any>) =>
    request(`/platform-admin/customers/${tenantId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  activateCustomer: async (tenantId: string) =>
    request(`/platform-admin/customers/${tenantId}/activate`, { method: 'POST' }),
  suspendCustomer: async (tenantId: string, reason?: string) =>
    request(`/platform-admin/customers/${tenantId}/suspend`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  deactivateCustomer: async (tenantId: string, reason?: string) =>
    request(`/platform-admin/customers/${tenantId}/deactivate`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  updateCustomerModules: async (tenantId: string, modules: string[]) =>
    request(`/platform-admin/customers/${tenantId}/modules`, {
      method: 'PUT',
      body: JSON.stringify({ modules }),
    }),
  updateCustomerLicense: async (tenantId: string, data: Record<string, any>) =>
    request(`/platform-admin/customers/${tenantId}/license`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getLicenses: async (params?: { search?: string; status?: string }) => {
    const clean = toCleanParams(params);
    const qs = new URLSearchParams(clean).toString();
    return request(`/platform-admin/licenses${qs ? `?${qs}` : ''}`);
  },
  getBranches: async (
    paramsOrTenantId?: string | { tenantId?: string; search?: string },
    signal?: AbortSignal
  ) => {
    const params =
      typeof paramsOrTenantId === 'string'
        ? { tenantId: paramsOrTenantId }
        : paramsOrTenantId || {};
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/platform-admin/branches' + (qs ? `?${qs}` : ''), signal ? { signal } : {});
  },
  addCustomerBranch: async (tenantId: string, data: Record<string, any>) =>
    request(`/platform-admin/customers/${tenantId}/branches`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateCustomerBranch: async (tenantId: string, branchId: string, data: Record<string, any>) =>
    request(`/platform-admin/customers/${tenantId}/branches/${branchId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  resetCustomerUserPassword: async (tenantId: string, userId: string, password: string, resetMfa = false) =>
    request(`/platform-admin/customers/${tenantId}/users/${userId}/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ password, resetMfa }),
    }),
  getActivity: async (
    params?: { page?: number; limit?: number; action?: string; entity?: string },
    signal?: AbortSignal
  ) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/platform-admin/activity' + (qs ? `?${qs}` : ''), signal ? { signal } : {});
  },
  getPrivacyOverview: async () => request('/platform-admin/privacy/overview'),
  getIncidents: async () => request('/platform-admin/privacy/incidents'),
  createIncident: async (data: Record<string, unknown>) =>
    request('/platform-admin/privacy/incidents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  updateIncident: async (id: string, data: Record<string, unknown>) =>
    request(`/platform-admin/privacy/incidents/${id}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  bulkUpdateIncidents: async (data: { ids: string[]; status: string; remediationNotes?: string }) =>
    request('/platform-admin/privacy/incidents/bulk-status', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  dispatchIncidentNotification: async (id: string, data: Record<string, unknown>) =>
    request(`/platform-admin/privacy/incidents/${id}/notify`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  retryIncidentNotification: async (notifId: string) =>
    request(`/platform-admin/privacy/incidents/notifications/${notifId}/retry`, {
      method: 'POST',
    }),
  getSubprocessors: async () => request('/platform-admin/privacy/subprocessors'),
  upsertSubprocessor: async (data: Record<string, unknown>) =>
    request('/platform-admin/privacy/subprocessors', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getDpas: async () => request('/platform-admin/privacy/dpa'),
  updateDpa: async (tenantId: string, data: Record<string, unknown>) =>
    request(`/platform-admin/privacy/dpa/${tenantId}`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getWebhookStatus: async () => request('/platform-admin/privacy/webhook-status'),
  saveWebhookConfig: async (data: { webhookUrl: string; secret?: string }) =>
    request('/platform-admin/privacy/webhook-config', { method: 'PUT', body: JSON.stringify(data) }),
  testWebhookPing: async () =>
    request('/platform-admin/privacy/webhook-test-ping', { method: 'POST', body: JSON.stringify({}) }),
};

export const privacyApi = {
  getNotice: async () => request('/privacy/notice'),
  getNotices: async () => request('/privacy/notices'),
  updateNotice: async (data: Record<string, unknown>) =>
    request('/privacy/notice', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  archiveNotice: async (id: string) =>
    request(`/privacy/notices/${id}/archive`, {
      method: 'POST',
    }),
  recordConsent: async (data: Record<string, unknown>) =>
    request('/privacy/consents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  verifyGuardianConsent: async (id: string, data: Record<string, unknown>) =>
    request(`/privacy/consents/${id}/verify-guardian`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  withdrawConsent: async (id: string, reason: string) =>
    request(`/privacy/consents/${id}/withdraw`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),
  getPatientConsents: async (patientId: string) =>
    request(`/privacy/patients/${patientId}/consents`),
  createRequest: async (data: Record<string, unknown>) =>
    request('/privacy/requests', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getRequests: async (params?: { status?: string; requestType?: string }) => {
    const qs = new URLSearchParams(toCleanParams(params)).toString();
    return request('/privacy/requests' + (qs ? `?${qs}` : ''));
  },
  getRequestById: async (id: string) => request(`/privacy/requests/${id}`),
  verifyRequestIdentity: async (id: string, data: Record<string, unknown>) =>
    request(`/privacy/requests/${id}/verify-identity`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  assignRequest: async (id: string, assignedToId: string) =>
    request(`/privacy/requests/${id}/assign`, {
      method: 'PUT',
      body: JSON.stringify({ assignedToId }),
    }),
  exportPatientData: async (patientId: string) =>
    request(`/privacy/patients/${patientId}/export`),
  createPatientExportJob: async (patientId: string, requestId?: string) =>
    request(`/privacy/patients/${patientId}/exports`, {
      method: 'POST',
      body: JSON.stringify({ requestId }),
    }),
  downloadExportJob: async (exportId: string, token: string) =>
    request(`/privacy/exports/${exportId}/download?token=${encodeURIComponent(token)}`),
  resolveRequest: async (id: string, data: Record<string, unknown>) =>
    request(`/privacy/requests/${id}/resolve`, {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  getRetentionPolicies: async () => request('/privacy/retention-policies'),
  upsertRetentionPolicy: async (data: Record<string, unknown>) =>
    request('/privacy/retention-policies', {
      method: 'PUT',
      body: JSON.stringify(data),
    }),
  executeRetentionSweep: async (data: { dryRun: boolean; category?: string }) =>
    request('/privacy/retention-policies/execute', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getRetentionExecutions: async () => request('/privacy/retention-executions'),
  retryRetentionExecution: async (id: string) =>
    request(`/privacy/retention-executions/${id}/retry`, {
      method: 'POST',
    }),
  getPrivacyAudit: async () => request('/privacy/audit'),
  getDpa: async () => request('/privacy/dpa'),
  acceptDpa: async (data?: { dpaVersion?: string; agreementReference?: string; acceptedByName?: string }) =>
    request('/privacy/dpa/accept', {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),
  getWebhookStatus: async () => request('/privacy/webhook-status'),
  saveWebhookConfig: async (data: { webhookUrl: string; secret?: string }) =>
    request('/privacy/webhook-config', { method: 'PUT', body: JSON.stringify(data) }),
  testWebhookPing: async () =>
    request('/privacy/webhook-test-ping', { method: 'POST', body: JSON.stringify({}) }),
  getIncidents: async () => request('/privacy/incidents'),
  createIncident: async (data: {
    title: string;
    description: string;
    severity?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL';
  }) =>
    request('/privacy/incidents', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
};

export const medicalDocumentsApi = {
  listCategories: async () => request('/medical-documents/categories'),
  createCategory: async (data: { code: string; name: string; description?: string; subTypes: string[] }) =>
    request('/medical-documents/categories', { method: 'POST', body: JSON.stringify(data) }),
  updateCategory: async (id: string, data: any) =>
    request(`/medical-documents/categories/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  list: async (params?: {
    search?: string;
    patientId?: string;
    categoryId?: string;
    documentType?: string;
    admissionId?: string;
    visitId?: string;
    status?: string;
    fromDate?: string;
    toDate?: string;
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    Object.entries(params || {}).forEach(([k, v]) => {
      if (v !== undefined && v !== '') qs.set(k, String(v));
    });
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/medical-documents${query}`);
  },
  upload: async (formData: FormData) => {
    const send = () => {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      return fetch(`${API_BASE}/medical-documents/upload`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
          ...(branchId ? { 'X-Branch-Id': branchId } : {}),
        },
        body: formData,
      });
    };
    let res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Upload failed');
    return json;
  },
  uploadVersion: async (id: string, formData: FormData) => {
    const send = () => {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      return fetch(`${API_BASE}/medical-documents/${encodeURIComponent(id)}/versions`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'XMLHttpRequest',
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
          ...(branchId ? { 'X-Branch-Id': branchId } : {}),
        },
        body: formData,
      });
    };
    let res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json?.error?.message || 'Version upload failed');
    return json;
  },
  fetchFileBlob: async (id: string, download = false): Promise<{ blob: Blob; contentType: string }> => {
    const url = `${API_BASE}/medical-documents/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`;
    const send = () => {
      const token = getStoredToken();
      const tenantId = getStoredTenantId();
      const branchId = getStoredBranchId();
      return fetch(url, {
        method: 'GET',
        credentials: 'include',
        headers: {
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
          ...(tenantId ? { 'X-Tenant-Id': tenantId } : {}),
          ...(branchId ? { 'X-Branch-Id': branchId } : {}),
        },
      });
    };
    let res = await send();
    if (res.status === 401 && (await refreshSession())) res = await send();
    if (!res.ok) {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson?.error?.message || 'Failed to load document file');
    }
    const blob = await res.blob();
    return { blob, contentType: res.headers.get('content-type') || blob.type || '' };
  },
  updateMetadata: async (id: string, data: any) =>
    request(`/medical-documents/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(data) }),
  history: async (id: string) => request(`/medical-documents/${encodeURIComponent(id)}/history`),
  fileUrl: (id: string, download = false) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    return `${base}/medical-documents/${encodeURIComponent(id)}/file${download ? '?download=1' : ''}`;
  },
};

export const dischargeSummaryApi = {
  list: async (params?: { category?: string; search?: string; patientId?: string; fromDate?: string; toDate?: string }) => {
    const qs = new URLSearchParams();
    if (params?.category) qs.set('category', params.category);
    if (params?.search) qs.set('search', params.search);
    if (params?.patientId) qs.set('patientId', params.patientId);
    if (params?.fromDate) qs.set('fromDate', params.fromDate);
    if (params?.toDate) qs.set('toDate', params.toDate);
    const query = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/discharge-summaries${query}`);
  },
  prefill: async (admissionId: string) =>
    request(`/discharge-summaries/admissions/${encodeURIComponent(admissionId)}/prefill`),
  saveDraft: async (data: any) =>
    request('/discharge-summaries', { method: 'POST', body: JSON.stringify(data) }),
  submit: async (id: string, comments?: string) =>
    request(`/discharge-summaries/${encodeURIComponent(id)}/submit`, {
      method: 'POST',
      body: JSON.stringify({ comments }),
    }),
  approve: async (id: string, data?: { doctorRegNumber?: string; doctorSignature?: string; comments?: string }) =>
    request(`/discharge-summaries/${encodeURIComponent(id)}/approve`, {
      method: 'POST',
      body: JSON.stringify(data || {}),
    }),
  amend: async (id: string, data: { amendmentReason: string; finalDiagnosis?: string; hospitalCourse?: string; dischargeCondition?: string }) =>
    request(`/discharge-summaries/${encodeURIComponent(id)}/amend`, {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  finalizeDischarge: async (id: string) =>
    request(`/discharge-summaries/${encodeURIComponent(id)}/finalize-discharge`, {
      method: 'POST',
    }),
  downloadPdfUrl: (id: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    return `${base}/discharge-summaries/${encodeURIComponent(id)}/pdf`;
  },
};

export const patientPortalApi = {
  guide: async (portalToken: string, event?: { event: string; page?: string }) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/guide`, {
      method: event ? 'POST' : 'GET',
      headers: { Authorization: `Bearer ${portalToken}`, 'Content-Type': 'application/json' },
      body: event && JSON.stringify(event),
      cache: 'no-store',
    });
    if (!res.ok) throw new Error('Guide is not available');
    return res.json();
  },
  listHospitals: async () => request('/patient-portal/public/hospitals'),
  getHospitalInfo: async (tenantCode?: string) => {
    const qs = tenantCode ? `?tenantCode=${encodeURIComponent(tenantCode)}` : '';
    return request(`/patient-portal/public/hospital-info${qs}`);
  },
  register: async (data: {
    tenantCode: string;
    fullName: string;
    branchId?: string;
    mobile: string;
    email: string;
    dateOfBirth?: string;
    gender?: string;
    password: string;
  }) =>
    request('/patient-portal/auth/register', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  activate: async (data: {
    tenantCode?: string;
    mrn: string;
    mobile: string;
    dateOfBirth: string;
    password: string;
  }) =>
    request('/patient-portal/auth/activate', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  login: async (data: { identifier?: string; mrn?: string; password: string; tenantCode?: string }) =>
    request('/patient-portal/auth/login', {
      method: 'POST',
      body: JSON.stringify(data),
    }),
  getDashboard: async (portalToken: string, patientId?: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const qs = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
    const res = await fetch(`${base}/patient-portal/me/dashboard${qs}`, {
      headers: { Authorization: `Bearer ${portalToken}` },
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to load patient dashboard');
    return json;
  },
  submitSupportRequest: async (
    portalToken: string,
    data: { category: string; subject: string; description: string }
  ) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/support-requests`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${portalToken}`,
      },
      body: JSON.stringify(data),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to submit support request');
    return json;
  },
  getBookingOptions: async (portalToken: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/booking-options`, {
      headers: { Authorization: `Bearer ${portalToken}` },
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to load booking options');
    return json;
  },
  getSlots: async (portalToken: string, doctorId: string, date: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(
      `${base}/patient-portal/me/slots?doctorId=${encodeURIComponent(doctorId)}&date=${encodeURIComponent(date)}`,
      { headers: { Authorization: `Bearer ${portalToken}` }, cache: 'no-store' }
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to load slots');
    return json;
  },
  listDocuments: async (portalToken: string, patientId?: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const qs = patientId ? `?patientId=${encodeURIComponent(patientId)}` : '';
    const res = await fetch(`${base}/patient-portal/me/documents${qs}`, {
      headers: { Authorization: `Bearer ${portalToken}` },
      cache: 'no-store',
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to load documents');
    return json;
  },
  uploadDocument: async (portalToken: string, formData: FormData) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/documents`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${portalToken}` },
      body: formData,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to upload document');
    return json;
  },
  downloadDocument: async (portalToken: string, docId: string, filename: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/documents/${encodeURIComponent(docId)}/download`, {
      headers: { Authorization: `Bearer ${portalToken}` },
    });
    if (!res.ok) {
      let msg = 'Failed to download document';
      try {
        const json = await res.json();
        msg = json?.error?.message || msg;
      } catch {
        // ignore non-json error body
      }
      throw new Error(msg);
    }
    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename || 'medical-document';
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);
  },
  bookAppointment: async (
    portalToken: string,
    data: {
      doctorId: string;
      branchId: string;
      departmentId: string;
      appointmentDate: string;
      startTime: string;
      endTime: string;
      reason?: string;
    }
  ) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/appointments`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${portalToken}`,
      },
      body: JSON.stringify(data),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to book appointment');
    return json;
  },
  cancelAppointment: async (portalToken: string, appointmentId: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/appointments/${encodeURIComponent(appointmentId)}/cancel`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${portalToken}` },
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to cancel appointment');
    return json;
  },
  withdrawConsent: async (portalToken: string, consentId: string, reason?: string) => {
    const base = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:4000/api/v1';
    const res = await fetch(`${base}/patient-portal/me/consents/withdraw`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${portalToken}`,
      },
      body: JSON.stringify({ consentId, reason }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json?.error?.message || 'Failed to withdraw consent');
    return json;
  },
};




