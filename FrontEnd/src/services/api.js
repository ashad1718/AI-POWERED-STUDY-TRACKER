import axios from 'axios';

export const getApiBaseURL = ({
  configuredURL = import.meta.env.VITE_API_URL,
  hostname = typeof window !== 'undefined' ? window.location.hostname : 'localhost',
} = {}) => {
  const normalizedURL = configuredURL?.trim().replace(/\/+$/, '');
  if (normalizedURL) return normalizedURL;
  const isLocalDev = hostname === 'localhost' || hostname === '127.0.0.1';
  if (!isLocalDev) {
    return '/api/v1';
  }
  return 'http://localhost:5000/api/v1';
};

// ─── Base Instance ─────────────────────────────────────────────────────────────
const api = axios.create({
  baseURL:          getApiBaseURL(),
  withCredentials:  true,   // sends httpOnly refresh token cookie automatically
  timeout:          15000,
  headers: { 'Content-Type': 'application/json' },
});

console.log('[API] API client initialized');

// ─── Request Interceptor: attach access token ─────────────────────────────────
api.interceptors.request.use(
  (config) => {
    const token = localStorage.getItem('accessToken');
    if (token) {
      config.headers.Authorization = `Bearer ${token}`;
    }
    return config;
  },
  (error) => Promise.reject(error)
);

// ─── Response Interceptor: auto-refresh on 401 ────────────────────────────────
let refreshPromise = null;

export const refreshAccessToken = async () => {
  if (refreshPromise) {
    console.log('[AUTH] Token refresh already in progress. Reusing existing refresh promise.');
    return refreshPromise;
  }

  console.log('[AUTH] Starting token refresh flow...');
  refreshPromise = (async () => {
    try {
      const { data } = await axios.post(
        `${getApiBaseURL()}/auth/refresh`,
        {},
        { withCredentials: true }
      );

      const newToken = data.data.accessToken;
      console.log('[AUTH] Token refreshed successfully. Saving to localStorage.');
      console.log('[AUTH] Refresh Successful');
      localStorage.setItem('accessToken', newToken);
      return newToken;
    } catch (refreshError) {
      console.error('[AUTH] Token refresh failed. Invalid/expired session. Clearing credentials.');
      localStorage.removeItem('accessToken');
      localStorage.removeItem('user');
      window.dispatchEvent(new CustomEvent('auth-logout', { detail: { expired: true } }));
      throw refreshError;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

api.interceptors.response.use(
  (response) => response,
  async (error) => {
    const originalRequest = error.config;
    if (!originalRequest) return Promise.reject(error);

    // Only attempt refresh on 401, and not on the refresh, login, register, or logout endpoints
    if (
      error.response?.status === 401 &&
      !originalRequest._retry &&
      !originalRequest.url.includes('/auth/refresh') &&
      !originalRequest.url.includes('/auth/login') &&
      !originalRequest.url.includes('/auth/register') &&
      !originalRequest.url.includes('/auth/logout')
    ) {
      originalRequest._retry = true;
      console.warn(`[AUTH] Token expired (401 Unauthorized) on request: ${originalRequest.url}. Retrying with refreshed token...`);

      try {
        const token = await refreshAccessToken();
        originalRequest.headers.Authorization = `Bearer ${token}`;
        return api(originalRequest);
      } catch (err) {
        return Promise.reject(err);
      }
    }

    return Promise.reject(error);
  }
);

// ─── Auth API calls ────────────────────────────────────────────────────────────
export const authAPI = {
  register: (data)   => api.post('/auth/register', data),
  login:    (data)   => api.post('/auth/login',    data),
  logout:   ()       => api.post('/auth/logout'),
  refresh:  ()       => api.post('/auth/refresh'),
  getMe:    (config) => api.get('/auth/me', config),
  forgotPassword: (data) => api.post('/auth/forgot-password', data),
  verifyOtp:      (data) => api.post('/auth/verify-otp', data),
  resendOtp:      (data) => api.post('/auth/resend-otp', data),
  resetPassword:  (data) => api.post('/auth/reset-password', data),
};

// ─── User API calls ───────────────────────────────────────────────────────────
export const userAPI = {
  getMe:           ()     => api.get('/users/me'),
  updateMe:        (data) => api.patch('/users/me', data),
  updatePassword:  (data) => api.patch('/users/me/password', data),
};

// ─── Session API calls ────────────────────────────────────────────────────────
export const sessionAPI = {
  create:  (data)   => api.post('/sessions', data),
  getAll:  (params, config) => api.get('/sessions', { ...config, params }),
  getOne:  (id, config)     => api.get(`/sessions/${id}`, config),
  remove:  (id)     => api.delete(`/sessions/${id}`),
};

// ─── Stats API calls ──────────────────────────────────────────────────────────
export const statsAPI = {
  overview: (config) => api.get('/stats/overview', config),
  weekly:   (week, config) => api.get('/stats/weekly', { ...config, params: week ? { week } : {} }),
  subjects: (config) => api.get('/stats/subjects', config),
  heatmap:  (config) => api.get('/stats/heatmap', config),
};

// ─── AI API calls ─────────────────────────────────────────────────────────────
export const aiAPI = {
  recommendation: () => api.get('/ai/recommendation'),
};

// ─── Achievement API calls ────────────────────────────────────────────────────
export const achievementAPI = {
  getAll: (config) => api.get('/achievements', config),
};

// ─── Subject API calls ────────────────────────────────────────────────────────
export const subjectAPI = {
  getAll: (params, config) => api.get('/subjects', { ...config, params }),
  create: (data)   => api.post('/subjects', data),
  update: (id, data) => api.put(`/subjects/${id}`, data),
  remove: (id)     => api.delete(`/subjects/${id}`),
};

// ─── Chapter API calls ────────────────────────────────────────────────────────
export const chapterAPI = {
  getAll: (params, config) => api.get('/chapters', { ...config, params }),
  create: (data)   => api.post('/chapters', data),
  update: (id, data) => api.put(`/chapters/${id}`, data),
  remove: (id)     => api.delete(`/chapters/${id}`),
};

// ─── Semester Progress & Setup API calls ─────────────────────────────────────
export const semesterAPI = {
  getProgress: (config) => api.get('/semester-progress', config),
  setupSemester: (data) => api.post('/semester-progress/setup', data),
};

// ─── Planner API calls ───────────────────────────────────────────────────────
export const plannerAPI = {
  getDaily: (initial = false, config) => api.get('/planner/daily', { ...config, params: { initial } }),
  getWeekly: (initial = false, config) => api.get('/planner/weekly', { ...config, params: { initial } }),
};

// ─── Exam API calls ──────────────────────────────────────────────────────────
export const examAPI = {
  getPredictions: (config) => api.get('/exams/predictions', config),
  create: (data) => api.post('/exams', data),
  update: (id, data) => api.put(`/exams/${id}`, data),
  remove: (id) => api.delete(`/exams/${id}`),
};

export default api;
