import React, { createContext, useContext, useEffect, useState, useCallback } from 'react';
import type { Session, User } from '@supabase/supabase-js';
import { supabase } from '@/lib/supabase';

export interface Profile {
  full_name?: string | null;
  phone?: string | null;
  budget_band?: string | null;
  area_interest?: string | null;
  timeline?: string | null;
  bedrooms_min?: number | null;
  priorities?: string[] | null;
}

interface AuthContextType {
  user: User | null;
  session: Session | null;
  profile: Profile | null;
  loading: boolean;
  signUp: (email: string, password: string, meta: Profile) => Promise<{ error?: string; needsConfirmation?: boolean }>;
  signIn: (email: string, password: string) => Promise<{ error?: string }>;
  signOut: () => Promise<void>;
  updateProfile: (patch: Profile) => Promise<{ error?: string }>;
  refreshProfile: () => Promise<void>;
}

const AuthContext = createContext<AuthContextType | undefined>(undefined);

/**
 * Live auth, backed by the DOORS-owned Supabase project.
 * A registered buyer = an auth user + a row in `profiles`.
 */
export const AuthProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [user, setUser] = useState<User | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [loading, setLoading] = useState(true);

  // A buyer who confirms their email signs in for the first time with no profile row yet: the
  // details they gave at sign-up travel in their account's metadata and are saved here.
  const loadProfile = useCallback(async (u: User) => {
    const { data, error: readError } = await supabase.from('profiles').select('*').eq('id', u.id).maybeSingle();
    if (data) { setProfile(data); return; }
    if (readError) { setProfile(null); return; } // a failed read is not a missing row: never overwrite
    const meta = (u.user_metadata ?? {}) as Profile;
    const fields: (keyof Profile)[] = ['full_name', 'phone', 'budget_band', 'area_interest'];
    const fromSignUp = Object.fromEntries(fields.filter((k) => meta[k]).map((k) => [k, meta[k]])) as Profile;
    // Insert only if still missing, so an existing brief is never replaced by sign-up details.
    const { error } = await supabase
      .from('profiles')
      .upsert({ id: u.id, email: u.email, ...fromSignUp }, { onConflict: 'id', ignoreDuplicates: true });
    if (error) { setProfile(null); return; }
    const { data: row } = await supabase.from('profiles').select('*').eq('id', u.id).maybeSingle();
    setProfile(row ?? fromSignUp);
  }, []);

  useEffect(() => {
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setUser(data.session?.user ?? null);
      if (data.session?.user) loadProfile(data.session.user);
      setLoading(false);
    });

    const { data: sub } = supabase.auth.onAuthStateChange((_event, s) => {
      setSession(s);
      setUser(s?.user ?? null);
      if (s?.user) loadProfile(s.user);
      else setProfile(null);
    });

    return () => {
      active = false;
      sub.subscription.unsubscribe();
    };
  }, [loadProfile]);

  const signIn = async (email: string, password: string) => {
    const { error } = await supabase.auth.signInWithPassword({ email, password });
    return error ? { error: error.message } : {};
  };

  const signUp = async (email: string, password: string, meta: Profile) => {
    const { data, error } = await supabase.auth.signUp({
      email,
      password,
      options: {
        data: meta,
        emailRedirectTo: `${window.location.origin}${import.meta.env.BASE_URL.replace(/\/$/, '')}/signin`,
      },
    });
    if (error) return { error: error.message };
    // With email confirmation on there is no session until the link is clicked.
    if (!data.session) return { needsConfirmation: true };
    const uid = data.user?.id;
    if (uid) {
      await supabase.from('profiles').upsert({ id: uid, email, ...meta });
      setProfile(meta);
    }
    return {};
  };

  const signOut = async () => {
    await supabase.auth.signOut();
    setUser(null);
    setSession(null);
    setProfile(null);
  };

  const updateProfile = async (patch: Profile) => {
    if (!user) return { error: 'Not signed in' };
    const { error } = await supabase
      .from('profiles')
      .upsert({ id: user.id, email: user.email, ...(profile || {}), ...patch });
    if (error) return { error: error.message };
    setProfile((prev) => ({ ...(prev || {}), ...patch }));
    return {};
  };

  const refreshProfile = async () => {
    if (user) await loadProfile(user);
  };

  return (
    <AuthContext.Provider
      value={{ user, session, profile, loading, signUp, signIn, signOut, updateProfile, refreshProfile }}
    >
      {children}
    </AuthContext.Provider>
  );
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used within AuthProvider');
  return ctx;
};
