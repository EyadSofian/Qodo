import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react';
import { api, onUnauthorized } from './api';
import type { User } from './types';

interface AuthState {
  user: User | null;
  loading: boolean;
  signIn: (email: string, password: string) => Promise<User>;
  signInWithGoogle: (credential: string) => Promise<User>;
  signOut: () => Promise<void>;
  refresh: () => Promise<void>;
  can: (permission: string) => boolean;
}

const AuthContext = createContext<AuthState | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      const { user: me } = await api.get<{ user: User | null }>('/auth/me');
      setUser((current) => JSON.stringify(current) === JSON.stringify(me) ? current : me);
    } catch {
      setUser(null);
    }
  }, []);

  useEffect(() => {
    refresh().finally(() => setLoading(false));
  }, [refresh]);

  // An administrator may change this account while its browser stays open.
  useEffect(() => {
    if (!user) return;
    let active = true;
    const onReturn = () => {
      if (document.visibilityState !== 'visible') return;
      api.get<{ user: User | null }>('/auth/me').then(({ user: me }) => {
        if (active) setUser((current) => JSON.stringify(current) === JSON.stringify(me) ? current : me);
      }).catch(() => {});
    };
    window.addEventListener('focus', onReturn);
    document.addEventListener('visibilitychange', onReturn);
    return () => {
      active = false;
      window.removeEventListener('focus', onReturn);
      document.removeEventListener('visibilitychange', onReturn);
    };
  }, [user?.id]);

  // A session that expires mid-visit drops straight back to the login screen.
  useEffect(() => onUnauthorized(() => setUser(null)), []);

  const signIn = useCallback(async (email: string, password: string) => {
    const { user: me } = await api.post<{ user: User }>('/auth/login', { email, password });
    setUser(me);
    return me;
  }, []);

  const signInWithGoogle = useCallback(async (credential: string) => {
    const { user: me } = await api.post<{ user: User }>('/auth/google', { credential });
    setUser(me);
    return me;
  }, []);

  const signOut = useCallback(async () => {
    try {
      await api.post('/auth/logout');
    } finally {
      setUser(null);
    }
  }, []);

  const value = useMemo<AuthState>(
    () => ({
      user,
      loading,
      signIn,
      signInWithGoogle,
      signOut,
      refresh,
      can: (permission) => Boolean(user?.effectivePermissions?.includes(permission)),
    }),
    [user, loading, signIn, signInWithGoogle, signOut, refresh]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}
