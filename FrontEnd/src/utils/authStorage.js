const ACCESS_TOKEN_KEY = 'accessToken';
const USER_KEY = 'user';
const AI_CHAT_KEY_PREFIX = 'ai_coach_messages:';

export const getStoredUser = () => {
  const stored = localStorage.getItem(USER_KEY);
  if (!stored) return null;

  try {
    return JSON.parse(stored);
  } catch {
    localStorage.removeItem(USER_KEY);
    return null;
  }
};

export const getUserScopedStorageKey = (user) => {
  const userId = user?.id || user?._id || user?.email;
  return userId ? `${AI_CHAT_KEY_PREFIX}${userId}` : null;
};

export const clearUserScopedStorage = () => {
  Object.keys(localStorage)
    .filter((key) => key.startsWith(AI_CHAT_KEY_PREFIX) || key === 'ai_coach_messages')
    .forEach((key) => localStorage.removeItem(key));
};

export const clearAuthStorage = () => {
  localStorage.removeItem(ACCESS_TOKEN_KEY);
  localStorage.removeItem(USER_KEY);
  clearUserScopedStorage();
};
