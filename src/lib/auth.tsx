import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { api } from "./api";
import type { SessionUser } from "../../shared/types";

export interface LoginResult {
  mfaRequired: boolean;
  challengeToken?: string;
}

export interface RegistrationStartResult {
  registrationToken: string;
  email: string;
  studentId: string | null;
  next: "VERIFY_EMAIL" | "FACE_ENROLMENT";
  emailDelivery: "EMAIL" | "DEV_ECHO" | "ADMIN_VERIFICATION";
  devCode?: string;
}

interface AuthContextValue {
  user: SessionUser | null;
  loading: boolean;
  /** Sign in with student ID or email + password. May return an MFA challenge. */
  login: (identifier: string, password: string) => Promise<LoginResult>;
  /** Complete a staff MFA challenge with a 6-digit authenticator code. */
  completeMfa: (challengeToken: string, code: string) => Promise<SessionUser>;
  registerStart: (payload: Record<string, unknown>) => Promise<RegistrationStartResult>;
  verifyEmail: (registrationToken: string, code: string) => Promise<{ next: string }>;
  resendEmail: (registrationToken: string) => Promise<{ message: string; emailDelivery: string; devCode?: string }>;
  /** Store the session user returned when face enrolment activates the account. */
  setSessionUser: (user: SessionUser) => void;
  logout: () => Promise<void>;
  refresh: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<SessionUser | null>(null);
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async () => {
    try {
      setUser(await api<SessionUser>("/auth/me"));
    } catch {
      setUser(null);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const login = useCallback(async (identifier: string, password: string): Promise<LoginResult> => {
    const result = await api<SessionUser | { mfaRequired: true; challengeToken: string }>("/auth/login", {
      method: "POST",
      body: JSON.stringify({ identifier, password }),
    });
    if (result && typeof result === "object" && "mfaRequired" in result && result.mfaRequired) {
      return { mfaRequired: true, challengeToken: result.challengeToken };
    }
    setUser(result as SessionUser);
    return { mfaRequired: false };
  }, []);

  const completeMfa = useCallback(async (challengeToken: string, code: string) => {
    const result = await api<SessionUser>("/auth/login/mfa", {
      method: "POST",
      body: JSON.stringify({ challengeToken, code }),
    });
    setUser(result);
    return result;
  }, []);

  const registerStart = useCallback(async (payload: Record<string, unknown>) => {
    return api<RegistrationStartResult>("/auth/register/start", {
      method: "POST",
      body: JSON.stringify(payload),
    });
  }, []);

  const verifyEmail = useCallback(async (registrationToken: string, code: string) => {
    return api<{ next: string }>("/auth/register/verify-email", {
      method: "POST",
      body: JSON.stringify({ registrationToken, code }),
    });
  }, []);

  const resendEmail = useCallback(async (registrationToken: string) => {
    return api<{ message: string; emailDelivery: string; devCode?: string }>("/auth/register/resend-email", {
      method: "POST",
      body: JSON.stringify({ registrationToken }),
    });
  }, []);

  const setSessionUser = useCallback((next: SessionUser) => {
    setUser(next);
  }, []);

  const logout = useCallback(async () => {
    await api("/auth/logout", { method: "POST" }).catch(() => undefined);
    setUser(null);
  }, []);

  const value = useMemo(
    () => ({ user, loading, login, completeMfa, registerStart, verifyEmail, resendEmail, setSessionUser, logout, refresh }),
    [user, loading, login, completeMfa, registerStart, verifyEmail, resendEmail, setSessionUser, logout, refresh],
  );
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
