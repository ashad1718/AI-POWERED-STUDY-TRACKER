import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AnimatePresence, motion } from 'framer-motion';
import gsap from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import Lenis from 'lenis';

gsap.registerPlugin(ScrollTrigger);

import BlobBackground   from './components/BlobBackground';
import Navbar           from './components/Navbar';
import Footer           from './components/Footer';

import { useAuth }      from './hooks/useAuth';
import { authAPI, refreshAccessToken, achievementAPI } from './services/api';
import { ThemeProvider } from './context/ThemeContext';
import { clearAuthStorage, getStoredUser } from './utils/authStorage';

const LandingPage = lazy(() => import('./pages/LandingPage.jsx'));
const LoginPage = lazy(() => import('./pages/LoginPage.jsx'));
const RegisterPage = lazy(() => import('./pages/RegisterPage.jsx'));
const Dashboard = lazy(() => import('./pages/Dashboard.jsx'));
const StudySessionPage = lazy(() => import('./pages/StudySessionPage.jsx'));
const ProfilePage = lazy(() => import('./pages/ProfilePage.jsx'));
const AICoachPage = lazy(() => import('./pages/AICoachPage.jsx'));
const SubjectManagerPage = lazy(() => import('./pages/SubjectManagerPage.jsx'));
const ChapterManagerPage = lazy(() => import('./pages/ChapterManagerPage.jsx'));
const SemesterSetupPage = lazy(() => import('./pages/SemesterSetupPage.jsx'));
const ForgotPasswordPage = lazy(() => import('./pages/ForgotPasswordPage.jsx'));
const VerifyOTPPage = lazy(() => import('./pages/VerifyOTPPage.jsx'));
const ResetPasswordPage = lazy(() => import('./pages/ResetPasswordPage.jsx'));
const AchievementsPage = lazy(() => import('./pages/AchievementsPage.jsx'));

export const ACHIEVEMENT_POLL_INTERVAL_MS = 60000;

const RouteLoading = () => (
  <div className="flex min-h-[50vh] items-center justify-center" role="status" aria-live="polite">
    <span className="w-10 h-10 border-4 border-secondary border-t-transparent rounded-full animate-spin" />
    <span className="sr-only">Loading page…</span>
  </div>
);

const PrivateRoute = ({ isLoggedIn, children }) => (
  isLoggedIn ? children : <Navigate to="/login" replace />
);

const PublicRoute = ({ isLoggedIn, children }) => (
  !isLoggedIn ? children : <Navigate to="/dashboard" replace />
);

const AppContent = () => {
  const location = useLocation();
  const navigate = useNavigate();

  const [isLoggedIn, setIsLoggedIn] = useState(() => {
    return !!localStorage.getItem('accessToken');
  });
  const [user, setUser] = useState(getStoredUser);
  const [isAuthLoading, setIsAuthLoading] = useState(true);

  const { login, register, logout } = useAuth(setIsLoggedIn, setUser);

  // ─── Initial Session Restoration & Verification ────────────────────────────
  useEffect(() => {
    const restoreSession = async () => {
      const isDev = import.meta.env.DEV;
      if (isDev) {
        console.log('[AUTH] Development Reload Detected');
        console.log('[AUTH] Session Preserved');
      }

      const token = localStorage.getItem('accessToken');
      if (token) {
        console.log('[AUTH] Verifying existing session...');
        try {
          const res = await authAPI.getMe();
          const verifiedUser = res.data.data;
          console.log('[AUTH] Current User Loaded');
          console.log('[AUTH] Session Restored');
          setUser(verifiedUser);
          setIsLoggedIn(true);
        } catch {
          console.warn('[AUTH] Startup token verification failed. Attempting refresh recovery...');
          try {
            if (!localStorage.getItem('accessToken')) {
              throw new Error('Session refresh was already rejected');
            }
            const newToken = await refreshAccessToken();
            if (newToken) {
              const res = await authAPI.getMe();
              const verifiedUser = res.data.data;
              console.log('[AUTH] Current User Loaded');
              console.log('[AUTH] Session Restored');
              setUser(verifiedUser);
              setIsLoggedIn(true);
            } else {
              throw new Error('Refresh token did not return a new access token');
            }
          } catch {
            console.error('[AUTH] Startup session verification and refresh both failed. Clearing session.');
            clearAuthStorage();
            setUser(null);
            setIsLoggedIn(false);
          }
        }
      } else {
        console.log('[AUTH] Attempting session restoration...');
        try {
          const newToken = await refreshAccessToken();
          if (newToken) {
            const res = await authAPI.getMe();
            const verifiedUser = res.data.data;
            console.log('[AUTH] Current User Loaded');
            console.log('[AUTH] Session Restored');
            setUser(verifiedUser);
            setIsLoggedIn(true);
          } else {
            setUser(null);
            setIsLoggedIn(false);
          }
        } catch {
          console.log('[AUTH] No active session found on startup.');
          clearAuthStorage();
          setUser(null);
          setIsLoggedIn(false);
        }
      }
      setIsAuthLoading(false);
    };

    restoreSession();
  }, []);

  // ─── Listen to Centralized Auth Logout Events (from interceptor) ─────────────
  useEffect(() => {
    const handleAuthLogout = (e) => {
      console.warn('[AUTH] Received logout event. Session invalidated.');
      logout();
      if (e.detail?.expired) {
        navigate('/login', { state: { message: 'Your session has expired. Please sign in again.' } });
      }
    };
    window.addEventListener('auth-logout', handleAuthLogout);
    return () => window.removeEventListener('auth-logout', handleAuthLogout);
  }, [logout, navigate]);

  // ─── Lenis Smooth Scroll ───────────────────────────────────────────────────
  useEffect(() => {
    if (window.innerWidth < 1024) return;
    const lenis = new Lenis({
      duration: 1.2,
      easing: (t) => Math.min(1, 1.001 - Math.pow(2, -10 * t)),
      smoothWheel: true,
      wheelMultiplier: 0.9,
    });
    lenis.on('scroll', ScrollTrigger.update);
    const rafTicker = (time) => lenis.raf(time * 1000);
    gsap.ticker.add(rafTicker);
    gsap.ticker.lagSmoothing(0);
    return () => { lenis.destroy(); gsap.ticker.remove(rafTicker); };
  }, []);

  // ─── Sync user to localStorage when it changes ────────────────────────────
  useEffect(() => {
    if (user) {
      localStorage.setItem('user', JSON.stringify(user));
    }
  }, [user]);

  // ─── Scroll-to anchor after navigation ────────────────────────────────────
  useEffect(() => {
    if (location.state?.scrollTo) {
      const el = document.getElementById(location.state.scrollTo);
      if (el) setTimeout(() => el.scrollIntoView({ behavior: 'smooth' }), 100);
      window.history.replaceState({}, document.title);
    }
  }, [location]);

  const [toasts, setToasts] = useState([]);
  const toastIdRef = useRef(0);
  const toastTimeoutsRef = useRef(new Set());

  useEffect(() => {
    const timeouts = toastTimeoutsRef.current;
    return () => {
      timeouts.forEach((timerId) => clearTimeout(timerId));
      timeouts.clear();
    };
  }, []);

  const addToast = useCallback((toast) => {
    toastIdRef.current += 1;
    const id = `${Date.now()}-${toastIdRef.current}`;
    setToasts((prev) => [...prev, { ...toast, id }]);
    const timerId = setTimeout(() => {
      toastTimeoutsRef.current.delete(timerId);
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 6000);
    toastTimeoutsRef.current.add(timerId);
  }, []);

  useEffect(() => {
    if (!isLoggedIn) return undefined;

    let isActive = true;
    let inFlightController = null;

    const checkAchievements = async () => {
      if (!isActive || document.visibilityState === 'hidden' || inFlightController) {
        return;
      }

      const controller = new AbortController();
      inFlightController = controller;

      try {
        const { data } = await achievementAPI.getAll({ signal: controller.signal });
        if (!isActive || controller.signal.aborted) return;

        if (data?.success && data?.data?.newlyUnlocked && data.data.newlyUnlocked.length > 0) {
          data.data.newlyUnlocked.forEach((ach) => {
            addToast({
              title: 'Achievement Unlocked! 🏆',
              desc: `${ach.name}: ${ach.desc}`,
              level: ach.level,
            });
          });
        }
      } catch (err) {
        if (
          controller.signal.aborted ||
          err?.name === 'AbortError' ||
          err?.name === 'CanceledError' ||
          err?.code === 'ERR_CANCELED'
        ) {
          return;
        }
        console.warn('[ACHIEVEMENTS] Failed to poll achievements');
      } finally {
        if (inFlightController === controller) {
          inFlightController = null;
        }
      }
    };

    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        checkAchievements();
      }
    };

    checkAchievements();
    const interval = setInterval(checkAchievements, ACHIEVEMENT_POLL_INTERVAL_MS);
    document.addEventListener('visibilitychange', handleVisibilityChange);

    return () => {
      isActive = false;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (inFlightController) {
        inFlightController.abort();
        inFlightController = null;
      }
    };
  }, [isLoggedIn, addToast]);

  const isDashboardRoute = [
    '/dashboard', '/study-session', '/profile', '/ai-coach',
    '/subjects', '/chapters', '/semester-setup', '/achievements'
  ].includes(location.pathname);

  // Render loading screen while verifying credentials
  if (isAuthLoading) {
    return (
      <div className="relative min-h-screen font-sans antialiased text-text-primary selection:bg-primary/30 select-none bg-background flex items-center justify-center">
        <BlobBackground />
        <div className="flex flex-col items-center space-y-6 z-10 p-8 rounded-3xl bg-surface/40 backdrop-blur-xl border border-border shadow-2xl max-w-sm text-center">
          <div className="relative flex items-center justify-center w-16 h-16">
            <span className="absolute w-16 h-16 border-4 border-secondary/20 rounded-full" />
            <span className="absolute w-16 h-16 border-4 border-t-secondary border-r-transparent border-b-transparent border-l-transparent rounded-full animate-spin" />
            <div className="p-3 bg-gradient-to-tr from-[#7B4DFF] to-[#00D4C7] rounded-xl flex items-center justify-center shadow-lg">
              <span className="w-6 h-6 rounded-full bg-white/10" />
            </div>
          </div>
          <div>
            <h3 className="text-lg font-bold text-text-primary tracking-tight">StudyAI</h3>
            <p className="text-xs text-text-secondary mt-1.5 font-medium">Verifying credentials and restoring session...</p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative min-h-screen font-sans antialiased text-text-primary selection:bg-primary/30 select-none bg-background transition-colors duration-300">
      <BlobBackground />

      <div className="flex flex-col min-h-screen">
        <Navbar isLoggedIn={isLoggedIn} handleLogout={logout} user={user} />
        
        <main className={`flex-grow w-full ${isDashboardRoute ? 'pt-28 pb-12 px-4 md:px-8 max-w-7xl mx-auto' : ''}`}>
          <AnimatePresence mode="wait">
            <Suspense fallback={<RouteLoading />}>
              <Routes location={location} key={location.pathname}>
              {/* Public/Landing Routes */}
              <Route path="/" element={<LandingPage />} />
              <Route path="/login"    element={<PublicRoute isLoggedIn={isLoggedIn}><LoginPage    handleLogin={login}    /></PublicRoute>} />
              <Route path="/register" element={<PublicRoute isLoggedIn={isLoggedIn}><RegisterPage handleLogin={register} /></PublicRoute>} />
              <Route path="/forgot-password" element={<PublicRoute isLoggedIn={isLoggedIn}><ForgotPasswordPage /></PublicRoute>} />
              <Route path="/verify-otp"      element={<PublicRoute isLoggedIn={isLoggedIn}><VerifyOTPPage /></PublicRoute>} />
              <Route path="/reset-password"  element={<PublicRoute isLoggedIn={isLoggedIn}><ResetPasswordPage /></PublicRoute>} />
              
              {/* Private Dashboard/App Routes */}
              <Route path="/dashboard"    element={<PrivateRoute isLoggedIn={isLoggedIn}><Dashboard        user={user} /></PrivateRoute>} />
              <Route path="/study-session"element={<PrivateRoute isLoggedIn={isLoggedIn}><StudySessionPage /></PrivateRoute>} />
              <Route path="/ai-coach"     element={<PrivateRoute isLoggedIn={isLoggedIn}><AICoachPage key={user?.id || user?._id || user?.email} user={user} /></PrivateRoute>} />
              <Route path="/profile"      element={<PrivateRoute isLoggedIn={isLoggedIn}><ProfilePage      user={user} /></PrivateRoute>} />
              <Route path="/subjects"     element={<PrivateRoute isLoggedIn={isLoggedIn}><SubjectManagerPage /></PrivateRoute>} />
              <Route path="/chapters"     element={<PrivateRoute isLoggedIn={isLoggedIn}><ChapterManagerPage /></PrivateRoute>} />
              <Route path="/semester-setup"element={<PrivateRoute isLoggedIn={isLoggedIn}><SemesterSetupPage /></PrivateRoute>} />
              <Route path="/achievements" element={<PrivateRoute isLoggedIn={isLoggedIn}><AchievementsPage /></PrivateRoute>} />
              
              {/* Fallback */}
              <Route path="*" element={<Navigate to={isLoggedIn ? "/dashboard" : "/"} replace />} />
              </Routes>
            </Suspense>
          </AnimatePresence>
        </main>
        
        {!isDashboardRoute && <Footer />}
      </div>

      {/* Toast notifications container */}
      <div className="fixed bottom-6 right-6 z-50 flex flex-col gap-3 pointer-events-none max-w-sm w-full px-4">
        <AnimatePresence>
          {toasts.map((toast) => {
            const colors = {
              bronze: 'border-[#CD7F32]/40 bg-surface/90 text-[#CD7F32]',
              silver: 'border-slate-300/40 bg-surface/90 text-slate-300',
              gold: 'border-[#FFD700]/40 bg-surface/90 text-[#FFD700]',
              diamond: 'border-[#B9F2FF]/40 bg-surface/90 text-[#B9F2FF]',
            }[toast.level] || 'border-primary/40 bg-surface/90 text-primary';

            return (
              <motion.div
                key={toast.id}
                initial={{ opacity: 0, y: 50, scale: 0.9 }}
                animate={{ opacity: 1, y: 0, scale: 1 }}
                exit={{ opacity: 0, y: -20, scale: 0.9, transition: { duration: 0.2 } }}
                className={`pointer-events-auto flex items-start gap-4 p-4 rounded-2xl border backdrop-blur-xl shadow-2xl ${colors}`}
                style={{
                  boxShadow: '0 8px 32px 0 rgba(0, 0, 0, 0.3)',
                }}
              >
                <div className="flex-grow">
                  <h4 className="text-sm font-bold tracking-tight">{toast.title}</h4>
                  <p className="text-xs text-text-secondary mt-1 font-medium leading-relaxed">{toast.desc}</p>
                </div>
                <button
                  onClick={() => setToasts((prev) => prev.filter((t) => t.id !== toast.id))}
                  aria-label="Dismiss notification"
                  className="text-text-secondary hover:text-text-primary transition-colors text-xs font-semibold p-1"
                >
                  ✕
                </button>
              </motion.div>
            );
          })}
        </AnimatePresence>
      </div>
    </div>
  );
};

const App = () => (
  <ThemeProvider>
    <Router>
      <AppContent />
    </Router>
  </ThemeProvider>
);

export default App;
