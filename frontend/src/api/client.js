import { API_BASE } from '../utils/constants';

const _inflight = new Map();
let _inMemoryToken = '';

try {
  _inMemoryToken = localStorage.getItem('criticbox_token') || '';
} catch (e) {}

export function setClientToken(token) {
  _inMemoryToken = token || '';
  try {
    if (token) {
      localStorage.setItem('criticbox_token', token);
    } else {
      localStorage.removeItem('criticbox_token');
    }
  } catch (e) {}
}

export function getClientToken() {
  if (_inMemoryToken) return _inMemoryToken;
  try {
    _inMemoryToken = localStorage.getItem('criticbox_token') || '';
    return _inMemoryToken;
  } catch (e) {
    return '';
  }
}

const TECHNICAL_ERROR_RE =
  /(exception calling application|pymysql|sqlalchemy|sqlalche\.me|operationalerror|failed to connect|connection refused|traceback)/i;

function _formatApiErrorMessage(status, data) {
  const raw =
    data?.detail ||
    (data?.erros ? data.erros.map((e) => e.mensagem).join(', ') : null) ||
    '';

  if (!raw || TECHNICAL_ERROR_RE.test(raw)) {
    if (status === 504) {
      return 'O servidor demorou para responder. Tente novamente em instantes.';
    }
    if (status >= 500) {
      return 'Serviço temporariamente indisponível. Tente novamente em instantes.';
    }
    return `Erro na requisição (${status})`;
  }

  return raw;
}

async function _doFetch(url, options, headers) {
  let res;
  try {
    res = await fetch(url, { ...options, headers });
  } catch (networkErr) {
    console.error(`[Criticbox:API] Erro de rede em ${url}:`, networkErr);
    const error = new Error('Não foi possível conectar ao servidor. Tente novamente em instantes.');
    error.status = 0;
    throw error;
  }

  if (res.status === 401) {
    console.warn('[Criticbox:API] 401 Não autorizado em:', url);
    setClientToken('');
    try {
      localStorage.removeItem('criticbox_user');
      localStorage.removeItem('criticbox_user_id');
    } catch (e) {}
    window.dispatchEvent(new CustomEvent('criticbox:unauthorized'));
  }

  let data = null;
  const contentType = res.headers.get('content-type');
  if (contentType && contentType.includes('application/json')) {
    data = await res.json();
  }

  if (!res.ok) {
    console.error(`[Criticbox:API] Falha HTTP ${res.status} em ${url}:`, data);
    const errorMsg = _formatApiErrorMessage(res.status, data);
    const error = new Error(errorMsg);
    error.status = res.status;
    error.data = data;
    throw error;
  }

  return data;
}

export async function apiFetch(endpoint, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const url = `${API_BASE}${endpoint}`;
  const headers = { ...options.headers };

  const token = getClientToken();
  if (token && !headers['Authorization']) {
    headers['Authorization'] = `Bearer ${token}`;
  }

  console.log(`[Criticbox:API] ${method} ${url}`, { hasToken: Boolean(token) });

  if (options.body && typeof options.body === 'object' && !(options.body instanceof FormData)) {
    headers['Content-Type'] = 'application/json';
    options.body = JSON.stringify(options.body);
  } else if (options.body && typeof options.body === 'string' && !headers['Content-Type']) {
    headers['Content-Type'] = 'application/json';
  }

  // Deduplica requisições GET simultâneas em trânsito
  if (method === 'GET') {
    const key = `${url}::${token || ''}`;
    if (_inflight.has(key)) {
      return _inflight.get(key);
    }
    const promise = _doFetch(url, options, headers).finally(() => {
      _inflight.delete(key);
    });
    _inflight.set(key, promise);
    return promise;
  }

  return _doFetch(url, options, headers);
}
