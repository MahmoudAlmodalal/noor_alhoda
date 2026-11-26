"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useRef,
  type ReactNode,
} from "react";
import { api } from "@/lib/api";
import {
  changeLocalPassword,
  clearSessionKey,
  hasCachedAuth,
  initializeOrUnlockSession,
  readAuth,
  restoreSessionKey,
  unlockOffline,
  updateSessionProfile,
  type SessionProfile,
} from "@/lib/db/auth";
import { resolveCachedProfile } from "@/lib/db/session-profile";
import { wipeDb, type AuthRow } from "@/lib/db/schema";
import { downloadFullDb, type DownloadProgress } from "@/lib/sync/download";
import { startSyncRunner, stopSyncRunner, triggerPush } from "@/lib/sync/runner";
import type { UserProfile } from "@/types/api";

// Auto-retry for the initial background download. Manual retry resets
// the counter; the watchdog inside downloadFullDb handles per-request
// timeouts, so these values only govern how quickly we recover from a
// server that bounces between up/down.
const MAX_AUTO_RETRIES = 4;
const RETRY_BASE_MS = 2_000;
const RETRY_CAP_MS = 30_000;

// Logout keeps the encrypted local DB on-device so the same user can
// re-login offline. A different user on the same device triggers a wipe
// inside `initializeOrUnlockSession` (OFFLINE_LOGIN_USER_MISMATCH guard).
// Explicit wipe is exposed via `wipeDeviceData()`.

/**
 * Rebuild `UserProfile` from the cached auth row for sessions that never see
 * a `/me` response — a reload while offline, and offline login. The
 * role-specific profile is the load-bearing part: without it, pages that
 * query by `student_profile.id` / `teacher_profile.id` render empty.
 */
async function userFromAuthRow(row: AuthRow): Promise<UserProfile> {
  const cached = await resolveCachedProfile(row);
  return {
    id: row.user_id,
    national_id: row.user_national_id,
    phone_number: "",
    role: row.user_role as UserProfile["role"],
    full_name: cached.full_name,
    student_profile: cached.student_profile,
    teacher_profile: cached.teacher_profile,
  };
}

/** The identity slice worth caching for restored / offline sessions. */
function sessionProfileOf(u: UserProfile): SessionProfile {
  return {
    student_profile_id: u.student_profile?.id ?? null,
    teacher_profile_id: u.teacher_profile?.id ?? null,
    parent_profile_id: u.parent_profile?.id ?? null,
    full_name: u.full_name,
  };
}

interface AuthContextValue {
  user: UserProfile | null;
  isLoading: boolean;
  isAuthenticated: boolean;
  /**
   * True when the user is authenticated AND the encrypted local DB has
   * been unlocked in this tab. Repos throw when this is false.
   */
  dbUnlocked: boolean;
  /**
   * True while the offline DB key is being derived/unwrapped in the
   * background after a successful online login. The dashboard renders
   * normally; `useQuery` returns null until this flips to false and
   * `dbUnlocked` becomes true.
   */
  isInstallingDb: boolean;
  isOfflineSession: boolean;
  /**
   * True when we just logged this user in AND no prior sync has landed on
   * this device (`auth.last_sync_at === null`). While true, a background
   * download is in flight (see `isDownloading`) and `InitialDownloadBanner`
   * shows progress without blocking the dashboard.
   */
  needsInitialDownload: boolean;
  markInitialDownloadComplete: () => void;
  /** True while `downloadFullDb()` is actively running in the background. */
  isDownloading: boolean;
  downloadProgress: DownloadProgress | null;
  downloadError: string | null;
  /** User-initiated retry from the banner; resets the auto-retry counter. */
  retryInitialDownload: () => void;
  login: (
    national_id: string,
    password: string
  ) => Promise<{ error: string | null; role: string | null; offline: boolean }>;
  logout: () => Promise<void>;
  /** Explicit, user-initiated wipe of the encrypted IndexedDB on this device. */
  wipeDeviceData: () => Promise<void>;
  /** Self-service password change. Updates the server, then re-wraps the local DB key. */
  changePassword: (
    currentPassword: string,
    newPassword: string
  ) => Promise<{ error: string | null }>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<UserProfile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [dbUnlocked, setDbUnlocked] = useState(false);
  const [isInstallingDb, setIsInstallingDb] = useState(false);
  const [isOfflineSession, setIsOfflineSession] = useState(false);
  const [needsInitialDownload, setNeedsInitialDownload] = useState(false);
  const [isDownloading, setIsDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<DownloadProgress | null>(null);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  // Bumping `runToken` re-arms the initial-download effect. Used by both
  // the auto-retry scheduler and the manual retry button.
  const [runToken, setRunToken] = useState(0);
  const autoAttemptRef = useRef(0);
  const inFlightRef = useRef(false);

  // Fetch server profile and hydrate user state.
  const fetchMe = useCallback(async (): Promise<boolean> => {
    const res = await api.me();
    if (res.success) {
      const data = res.data;
      const profile: UserProfile = {
        id: data.id as string,
        national_id: data.national_id as string,
        phone_number: data.phone_number as string,
        role: data.role as UserProfile["role"],
        full_name:
          `${data.first_name || ""} ${data.last_name || ""}`.trim() ||
          (data.full_name as string),
        student_profile: data.student_profile as UserProfile["student_profile"],
        teacher_profile: data.teacher_profile as UserProfile["teacher_profile"],
        parent_profile: data.parent_profile as UserProfile["parent_profile"],
      };
      setUser(profile);
      // Cache the profile ids so a later reload or offline login can rebuild
      // them without /me — otherwise every id-keyed page reads empty.
      void updateSessionProfile(sessionProfileOf(profile)).catch(() => {
        // DB may still be locked at this point; the next login re-caches.
      });
      return true;
    }
    if (res.error?.code === 401 || res.error?.code === 403) {
      localStorage.removeItem("access_token");
      localStorage.removeItem("refresh_token");
    }
    return false;
  }, []);

  const downloadDoneRef = useRef(false);
  // Credentials for the in-progress post-login install, kept so the
  // watchdog below can re-kick an install that never completed (the crypto
  // install needs the plaintext password, which only login() has).
  const pendingInstallRef = useRef<{
    u: UserProfile;
    password: string;
    startedAt: number;
  } | null>(null);
  const installInFlightRef = useRef(false);
  // Bumped on every login/logout so a stale install that completes late
  // (after logout or an account switch) cannot resurrect session state.
  const installSeqRef = useRef(0);
  // The raw initializeOrUnlockSession promise of the latest attempt. The
  // 60s race-timeout abandons the await but does NOT cancel the underlying
  // crypto/IDB work, so the next attempt must wait for this to settle
  // before starting — otherwise two installs can interleave IDB writes
  // (worst case across an account switch: wipe/write sequences racing).
  const rawInstallRef = useRef<Promise<void> | null>(null);

  const markInitialDownloadComplete = useCallback(() => {
    downloadDoneRef.current = true;
    setNeedsInitialDownload(false);
    startSyncRunner();
  }, []);

  // Kick off the initial full-DB download as a background task whenever
  // the app determines this is the first login on this device and the DB
  // is unlocked. Pages render with their existing empty states and
  // populate via `emitChanges` → `useQuery` as tables are upserted. The
  // banner component (`InitialDownloadBanner`) reads download state from
  // this context and renders a non-blocking progress strip.
  useEffect(() => {
    if (!needsInitialDownload || !dbUnlocked || isOfflineSession) return;
    if (inFlightRef.current) return;

    inFlightRef.current = true;
    let cancelled = false;
    setIsDownloading(true);
    setDownloadError(null);
    setDownloadProgress({ phase: "downloading", percent: 0 });

    void (async () => {
      try {
        const result = await downloadFullDb((p) => {
          if (!cancelled) setDownloadProgress(p);
        });
        if (cancelled) return;
        if (result.ok) {
          autoAttemptRef.current = 0;
          setDownloadError(null);
          setIsDownloading(false);
          setDownloadProgress(null);
          markInitialDownloadComplete();
        } else if (result.error === "logout") {
          // Logout raced the download; state is already cleared.
          setIsDownloading(false);
        } else {
          setDownloadError(result.error ?? "فشل التنزيل.");
          setIsDownloading(false);
        }
      } catch (err) {
        if (cancelled) return;
        console.error("[AuthContext] initial download threw:", err);
        setDownloadError(err instanceof Error ? err.message : String(err));
        setIsDownloading(false);
      } finally {
        inFlightRef.current = false;
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [
    needsInitialDownload,
    dbUnlocked,
    isOfflineSession,
    runToken,
    markInitialDownloadComplete,
  ]);

  // Auto-retry on error with exponential backoff, capped at MAX_AUTO_RETRIES.
  // After the cap, only `retryInitialDownload` (manual button) re-arms.
  useEffect(() => {
    if (!downloadError || isOfflineSession) return;
    if (autoAttemptRef.current >= MAX_AUTO_RETRIES) return;
    const delay = Math.min(
      RETRY_BASE_MS * 2 ** autoAttemptRef.current,
      RETRY_CAP_MS
    );
    autoAttemptRef.current += 1;
    const id = setTimeout(() => {
      setDownloadError(null);
      setRunToken((t) => t + 1);
    }, delay);
    return () => clearTimeout(id);
  }, [downloadError, isOfflineSession]);

  const retryInitialDownload = useCallback(() => {
    autoAttemptRef.current = 0;
    setDownloadError(null);
    setRunToken((t) => t + 1);
  }, []);



  // Connectivity restored: upgrade an offline-verified session once the
  // server confirms the token, resume a stalled initial download, and flush
  // queued edits. This must NOT be gated on isOfflineSession: a hard reload
  // while offline boots with isOfflineSession=true, and when the initial
  // download never completed the sync runner was never started — so this
  // listener is the only path that resumes anything after reconnection.
  // Queued edits flush first: a pending outbox must not wait behind a full
  // re-download.
  useEffect(() => {
    const onOnline = () => {
      if (isOfflineSession) {
        void fetchMe().then((ok) => {
          if (ok) setIsOfflineSession(false);
        });
      }
      if (needsInitialDownload) {
        void triggerPush().catch(() => {
          // The sync runner's own online/heartbeat path retries shortly.
        });
        retryInitialDownload();
      }
    };
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [isOfflineSession, needsInitialDownload, fetchMe, retryInitialDownload]);

  // On boot: if tokens exist and network is available, refresh user from
  // /me. DB remains locked until the user logs in (enters password).
  useEffect(() => {
    let isMounted = true;

    const bootstrapAuth = async () => {
      if (typeof window === "undefined") {
        if (isMounted) setIsLoading(false);
        return;
      }

      const isLoginPage = window.location.pathname.startsWith("/login");
      const token = localStorage.getItem("access_token");
      if (!token) {
        // No tokens → must log in again. Drop any stale session key so the
        // next user on this tab can't reuse a dangling unlock.
        clearSessionKey();
        if (isMounted) setIsLoading(false);
        return;
      }

      // Restore the DB key from sessionStorage or via BroadcastChannel from another open tab.
      // Hydrate user state from the cached auth row so pages render
      // immediately instead of bouncing to /login.
      const restored = await restoreSessionKey();
      if (restored) {
        const row = await readAuth();
        if (row && isMounted) {
          setUser(await userFromAuthRow(row));
          setDbUnlocked(true);
          setIsOfflineSession(false);
          if (row.last_sync_at === null) {
            setNeedsInitialDownload(true);
          } else {
            startSyncRunner();
          }
        } else if (!row) {
          clearSessionKey();
        }
      }

      // A restored local session is sufficient to render immediately. Never
      // block ProtectedRoute on /me: when the browser is offline, that request
      // can take the full fetch timeout and hide OfflineBanner behind a spinner.
      if (restored) {
        const offline = typeof navigator !== "undefined" && !navigator.onLine;
        if (isMounted) {
          setIsOfflineSession(offline);
          setIsLoading(false);
        }
        if (!offline) void fetchMe();
        return;
      }

      // Refresh the user from /me (with retry for transient network errors).
      // On success, server data overrides the minimal state we set from IDB.
      // On 401/403, fetchMe clears tokens; on network failure we keep them so
      // the sync runner can retry once connectivity returns.
      const MAX_RETRIES = restored ? 2 : 1;
      const RETRY_DELAY_MS = 1500;
      let fetched = false;

      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        try {
          if (await fetchMe()) {
            fetched = true;
            break;
          }
          if (!localStorage.getItem("access_token")) break;
        } catch {
          // network error — fall through to retry
        }
        if (attempt < MAX_RETRIES - 1) {
          await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
        }
      }

      if (!restored && !fetched) {
        // Token exists but session key could not be restored and online /me fetch did not succeed.
        // Redirect to /login WITHOUT clearing localStorage tokens, but ONLY if not already on /login path.
        if (isMounted) setIsLoading(false);
        if (!isLoginPage && typeof window !== "undefined") {
          window.location.href = "/login?reason=new_tab";
        }
        return;
      }

      if (isMounted) setIsLoading(false);
    };

    void bootstrapAuth();

    return () => {
      isMounted = false;
    };
  }, [fetchMe]);

  // Background DB install: derives/unwraps the encrypted-DB key after the
  // online login has already resolved. Runs off the LoginForm's await, so
  // PBKDF2 + bcrypt no longer hold up the redirect to the dashboard. Any
  // failure here can't abort the redirect, so we clear state and bounce
  // back to /login with a reason code instead.
  const installDbInBackground = useCallback(
    async (u: UserProfile, password: string) => {
      const seq = installSeqRef.current;
      try {
        // Serialize installs: wait for the previous attempt's underlying op
        // to fully settle (its race-timeout does not cancel it). Never
        // rejects — the stored promise is pre-caught. If a previous op
        // wedges forever its own timeout redirects to /login, ending this
        // provider's lifetime, so waiting here cannot deadlock a session.
        const prev = rawInstallRef.current;
        if (prev) await prev;
        if (seq !== installSeqRef.current) {
          console.warn("[AuthContext] discarding queued stale DB install");
          return;
        }

        console.time("[AuthContext] DB install");
        console.log("[AuthContext] Starting DB install for user", u.national_id);

        // Guard against a hung crypto/IDB operation with a timeout.
        const DB_INSTALL_TIMEOUT_MS = 60_000;
        const installPromise = initializeOrUnlockSession({
          password,
          userId: u.id,
          userNationalId: u.national_id,
          userRole: u.role,
          profile: sessionProfileOf(u),
        });
        rawInstallRef.current = installPromise.then(
          () => undefined,
          () => undefined
        );
        let timeoutId: ReturnType<typeof setTimeout> | undefined;
        const timeoutPromise = new Promise<never>((_, reject) => {
          timeoutId = setTimeout(
            () => reject(new Error("DB_INSTALL_TIMEOUT")),
            DB_INSTALL_TIMEOUT_MS
          );
        });
        await Promise.race([installPromise, timeoutPromise]);
        if (timeoutId) clearTimeout(timeoutId);

        if (seq !== installSeqRef.current) {
          // A logout or account switch happened while installing; do not
          // resurrect session state for the previous identity.
          console.warn("[AuthContext] discarding stale DB install result");
          return;
        }
        console.timeEnd("[AuthContext] DB install");
        console.log("[AuthContext] DB install succeeded, unlocking…");
        setDbUnlocked(true);
        setIsOfflineSession(false);

        void fetchMe();

        // readAuth can wedge on a blocked IndexedDB transaction; never let
        // it stall the post-install flow forever. Fall back to requiring
        // the initial download — it is idempotent and self-heals.
        let row: Awaited<ReturnType<typeof readAuth>> | undefined;
        try {
          row = await Promise.race([
            readAuth(),
            new Promise<never>((_, reject) =>
              setTimeout(() => reject(new Error("READ_AUTH_TIMEOUT")), 10_000)
            ),
          ]);
        } catch {
          row = undefined;
        }
        if (!row || row.last_sync_at === null) {
          setNeedsInitialDownload(true);
        } else {
          downloadDoneRef.current = true;
          startSyncRunner();
        }
      } catch (err) {
        console.error("[AuthContext] background DB install failed:", err);
        clearSessionKey();
        localStorage.removeItem("access_token");
        localStorage.removeItem("refresh_token");
        setUser(null);
        setDbUnlocked(false);
        if (typeof window !== "undefined") {
          window.location.href = "/login?reason=install_failed";
        }
      } finally {
        console.timeEnd("[AuthContext] DB install");
        pendingInstallRef.current = null;
        installInFlightRef.current = false;
        setIsInstallingDb(false);
      }
    },
    [fetchMe]
  );

  // Self-healing watchdog: the initial download is kicked from several
  // places (post-login install, session restore, the online listener, the
  // retry button) and every kick depends on a specific state transition
  // landing in the right order. A missed transition once left fresh logins
  // with an unlocked but empty local DB: no banner, no error, no sync —
  // login + /me succeeded but not a single /api/sync/pull went out
  // (reproduced in e2e: workflows cross-role tests, 2026-11-26). While the
  // DB is unlocked, re-check the auth row and re-arm the download whenever
  // it is still required but nothing is in flight.
  useEffect(() => {
    if (!user || isOfflineSession) return;
    const id = setInterval(() => {
      if (!dbUnlocked) {
        // The DB never unlocked: the post-login install never finished.
        // Re-kick it, but only when no install attempt is in flight — the
        // install's own 60s race-timeout clears the flag even on a hang,
        // so this never overlaps two installs.
        const pending = pendingInstallRef.current;
        if (pending && !installInFlightRef.current) {
          console.warn(
            "[AuthContext] install watchdog: DB never unlocked, re-kicking install"
          );
          installSeqRef.current += 1;
          pendingInstallRef.current = { ...pending, startedAt: Date.now() };
          installInFlightRef.current = true;
          void installDbInBackground(pending.u, pending.password);
        }
        return;
      }
      if (inFlightRef.current || downloadDoneRef.current) return;
      // The DB is unlocked but the initial download may never have started
      // (observed stuck state: login + /me succeed, zero /api/sync/pull, no
      // banner). readAuth itself can wedge, so bound it and treat a timeout
      // like a missing row: both safely re-arm the idempotent download.
      void Promise.race([
        readAuth(),
        new Promise<undefined>((resolve) =>
          setTimeout(() => resolve(undefined), 8_000)
        ),
      ])
        .then((row) => {
          if (
            (!row || row.last_sync_at === null) &&
            !inFlightRef.current &&
            !downloadDoneRef.current
          ) {
            console.warn(
              "[AuthContext] initial download watchdog: re-arming a download that never started"
            );
            autoAttemptRef.current = 0;
            setDownloadError(null);
            setNeedsInitialDownload(true);
            setRunToken((t) => t + 1);
          }
        })
        .catch(() => {
          // Best-effort; the next tick re-checks.
        });
    }, 5_000);
    return () => clearInterval(id);
  }, [user, dbUnlocked, isOfflineSession, installDbInBackground]);

  const login = useCallback(
    async (
      national_id: string,
      password: string
    ): Promise<{ error: string | null; role: string | null; offline: boolean }> => {
      // 1. Try online login. Populates tokens on success.
      const res = await api.login({ national_id, password });

      if (res.success) {
        const u = res.data.user;
        // The login response already contains a full UserProfile (role +
        // role-specific profile), so the dashboard shell and RoleGate can
        // render with just this. Hand off the heavy crypto install to the
        // background so the LoginForm's spinner clears in ~1 RTT.
        setUser(u);
        setIsInstallingDb(true);
        installSeqRef.current += 1;
        pendingInstallRef.current = { u, password, startedAt: Date.now() };
        installInFlightRef.current = true;
        void installDbInBackground(u, password);
        return { error: null, role: u.role, offline: false };
      }

      // 2. Online login failed. If it's a network error and we have a
      //    cached auth row for this national_id, try offline login.
      const isNetworkError = res.error.code === 0;
      if (isNetworkError && (await hasCachedAuth())) {
        try {
          const row = await unlockOffline({ password, userNationalId: national_id });
          // Offline login succeeded — hydrate user state from cache, profile
          // included. There is no /me to fall back on here, so a profile-less
          // user would leave every id-keyed page permanently empty.
          setUser(await userFromAuthRow(row));
          setDbUnlocked(true);
          setIsOfflineSession(true);
          // Offline session with no prior sync = nothing to show; force a
          // user-visible message by flagging the download requirement. The
          // InitialDownloadBanner will show an offline hint until they reconnect.
          if (row.last_sync_at === null) {
            setNeedsInitialDownload(true);
          } else {
            startSyncRunner();
          }
          return { error: null, role: row.user_role, offline: true };
        } catch (err) {
          const code = err instanceof Error ? err.message : String(err);
          const message =
            code === "OFFLINE_LOGIN_INVALID_PASSWORD"
              ? "كلمة المرور غير صحيحة."
              : code === "OFFLINE_LOGIN_USER_MISMATCH"
                ? "رقم الهوية لا يطابق الحساب المسجّل على هذا الجهاز."
                : "تعذّر تسجيل الدخول دون اتصال. يجب تسجيل الدخول أونلاين أولاً.";
          return { error: message, role: null, offline: false };
        }
      }

      if (isNetworkError) {
        return {
          error: "يجب الاتصال بالإنترنت لتسجيل الدخول لأول مرة على هذا الجهاز.",
          role: null,
          offline: false,
        };
      }

      return { error: res.error.message, role: null, offline: false };
    },
    [installDbInBackground]
  );

  const logout = useCallback(async () => {
    stopSyncRunner();
    try {
      await api.logout();
    } catch {
      // Offline logout — just proceed to clear local state.
    }
    clearSessionKey();
    installSeqRef.current += 1;
    pendingInstallRef.current = null;
    installInFlightRef.current = false;
    downloadDoneRef.current = false;
    setDbUnlocked(false);
    setIsOfflineSession(false);
    setNeedsInitialDownload(false);
    setIsDownloading(false);
    setDownloadProgress(null);
    setDownloadError(null);
    autoAttemptRef.current = 0;
    setUser(null);
    // Keep the encrypted IndexedDB so the same user can re-login offline.
    // A different user triggers a wipe via initializeOrUnlockSession.
    window.location.href = "/login";
  }, []);

  const changePassword = useCallback(
    async (
      currentPassword: string,
      newPassword: string
    ): Promise<{ error: string | null }> => {
      if (!user) return { error: "يجب تسجيل الدخول أولاً." };

      const res = await api.patch<Record<string, unknown>>(
        `/api/users/${user.id}/`,
        { password: newPassword }
      );
      if (!res.success) {
        return { error: res.error.message };
      }

      try {
        await changeLocalPassword(currentPassword, newPassword);
      } catch {
        // Server-side change already succeeded; the local re-wrap only
        // affects offline unlock on this device and can be retried by
        // logging out and back in with the new password.
      }

      return { error: null };
    },
    [user]
  );

  const wipeDeviceData = useCallback(async () => {
    stopSyncRunner();
    try {
      await api.logout();
    } catch {
      // ignore
    }
    clearSessionKey();
    setDbUnlocked(false);
    setIsInstallingDb(false);
    setIsOfflineSession(false);
    setNeedsInitialDownload(false);
    setIsDownloading(false);
    setDownloadProgress(null);
    setDownloadError(null);
    autoAttemptRef.current = 0;
    setUser(null);
    localStorage.removeItem("access_token");
    localStorage.removeItem("refresh_token");

    // Try Dexie's delete first (with a short timeout), then fall back to
    // the raw IDB API which works even when a Dexie connection is stuck.
    try {
      const dexieDelete = wipeDb();
      const timeout = new Promise<void>((_, reject) =>
        setTimeout(() => reject(new Error("wipe_timeout")), 3_000)
      );
      await Promise.race([dexieDelete, timeout]);
    } catch {
      // Dexie delete timed out or failed — use the raw IDB API.
      console.warn("[wipeDeviceData] Dexie delete blocked, using raw IDB deleteDatabase");
      try {
        await new Promise<void>((resolve, reject) => {
          const req = indexedDB.deleteDatabase("noor_alhuda_local");
          req.onsuccess = () => resolve();
          req.onerror = () => reject(req.error);
          req.onblocked = () => {
            // Force-close all connections by nulling the singleton
            console.warn("[wipeDeviceData] IDB delete blocked, redirecting anyway");
            resolve();
          };
        });
      } catch {
        // non-fatal
      }
    }
    window.location.href = "/login";
  }, []);

  return (
    <AuthContext.Provider
      value={{
        user,
        isLoading,
        isAuthenticated: !!user,
        dbUnlocked,
        isInstallingDb,
        isOfflineSession,
        needsInitialDownload,
        markInitialDownloadComplete,
        isDownloading,
        downloadProgress,
        downloadError,
        retryInitialDownload,
        login,
        logout,
        wipeDeviceData,
        changePassword,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used within AuthProvider");
  return ctx;
}
