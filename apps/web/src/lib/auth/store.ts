import type { AccountIdentity, CloudSession } from "@uichat-mira/cloud-auth-contracts";
import { createStore, type StoreApi } from "zustand/vanilla";
import type { CloudAuthClient } from "./client";
import { createAuthFailure, toAuthFailure, type AuthFailure } from "./errors";
import type { SessionStorageAdapter } from "./session-storage";

export type AuthStatus = "idle" | "restoring" | "authenticated" | "unauthenticated" | "unavailable";

export type AuthOperation = "login" | "handoff" | "restore" | "renew" | "changePassword" | "logout";

export type AuthNotice = "login_succeeded" | "session_renewed" | "password_changed";

export interface AuthStoreState {
  status: AuthStatus;
  account: AccountIdentity | null;
  expiresAt: string | null;
  failure: AuthFailure | null;
  notice: AuthNotice | null;
  pending: AuthOperation | null;
  login(username: string, password: string): Promise<void>;
  handoff(code: string): Promise<void>;
  restore(): Promise<void>;
  renew(): Promise<void>;
  maintainBrowserSession(): Promise<void>;
  changePassword(currentPassword: string, newPassword: string): Promise<void>;
  logout(): Promise<void>;
  clearFailure(): void;
  /** Invalidate only the token that actually failed (never revoke a newer session). */
  invalidateSession(sessionToken: string): void;
  /**
   * Returns the persisted bearer for the current Cloud Session without changing
   * auth state. Consumers such as the Host grant client must treat it as an
   * opaque credential and never render or log it.
   */
  getSessionToken(): string | null;
}

export interface AuthStoreDependencies {
  client: CloudAuthClient;
  storage: SessionStorageAdapter;
}

export type AuthStore = StoreApi<AuthStoreState>;

export function createAuthStore({ client, storage }: AuthStoreDependencies): AuthStore {
  let restoreGeneration = 0;
  // Real user activity, not a background heartbeat, extends browser identity.
  let lastBrowserAttempt = Date.now();
  const browserActivityInterval = 5 * 60_000;

  return createStore<AuthStoreState>((set, get) => ({
    status: "idle",
    account: null,
    expiresAt: null,
    failure: null,
    notice: null,
    pending: null,

    async login(username, password) {
      if (get().pending !== null) return;
      restoreGeneration += 1;
      set({ pending: "login", failure: null, notice: null });

      try {
        const issued = await client.login({ username, password });
        lastBrowserAttempt = Date.now();
        applySession(set, storage, issued.sessionToken, issued, "login_succeeded");
      } catch (error) {
        const failure = toAuthFailure(error);
        set((state) => ({
          status: state.status === "authenticated" ? state.status : "unauthenticated",
          failure,
          pending: null,
        }));
      }
    },

    async handoff(code) {
      if (get().pending !== null) return;
      restoreGeneration += 1;
      set({
        status: get().status === "authenticated" ? "authenticated" : "restoring",
        pending: "handoff",
        failure: null,
        notice: null,
      });

      try {
        const issued = await client.exchangeBrowserHandoff(code);
        lastBrowserAttempt = Date.now();
        applySession(set, storage, issued.sessionToken, issued, "login_succeeded");
      } catch (error) {
        const failure = toAuthFailure(error);
        set({
          status: "unauthenticated",
          account: null,
          expiresAt: null,
          failure,
          notice: null,
          pending: null,
        });
      }
    },

    async restore() {
      if (get().pending !== null) return;

      const persisted = storage.load();
      if (persisted && client.hasBrowserSession()) {
        set({ status: "restoring", pending: "restore", failure: null, notice: null });
        await runSessionOperation(set, storage, persisted.sessionToken, async () => {
          const issued = await client.restoreBrowserSession(persisted.sessionToken);
          lastBrowserAttempt = Date.now();
          return { sessionToken: issued.sessionToken, session: issued };
        });
        return;
      }
      if (!persisted) {
        if (!client.hasBrowserSession()) {
          setUnauthenticated(set);
          return;
        }
        // Do not hold the login form in a blocking "restoring" state while the
        // optional cookie restore resolves; a concurrent manual login wins.
        const generation = ++restoreGeneration;
        try {
          const issued = await client.restoreBrowserSession();
          if (
            generation !== restoreGeneration ||
            storage.load() !== null ||
            get().pending !== null
          ) {
            return;
          }
          lastBrowserAttempt = Date.now();
          applySession(set, storage, issued.sessionToken, issued);
        } catch (error) {
          if (
            generation !== restoreGeneration ||
            storage.load() !== null ||
            get().pending !== null
          ) {
            return;
          }
          const failure = toAuthFailure(error);
          if (failure.kind === "reauth_required") {
            setUnauthenticated(set);
          } else {
            set({ status: "unavailable", failure, notice: null, pending: null });
          }
        }
        return;
      }

      set({
        status: "restoring",
        pending: "restore",
        failure: null,
        notice: null,
      });

      await runSessionOperation(set, storage, persisted.sessionToken, async () => {
        const session = await client.getSession(persisted.sessionToken);
        return { sessionToken: persisted.sessionToken, session };
      });
    },

    async renew() {
      if (get().pending !== null) return;

      const persisted = storage.load();
      if (!persisted) {
        setUnauthenticated(set, createAuthFailure("reauth_required"));
        return;
      }

      set({ pending: "renew", failure: null, notice: null });

      const applied = await runSessionOperation(set, storage, persisted.sessionToken, async () => {
        const issued = client.hasBrowserSession()
          ? await client.restoreBrowserSession(persisted.sessionToken)
          : await client.renewSession(persisted.sessionToken);
        lastBrowserAttempt = Date.now();
        return { sessionToken: issued.sessionToken, session: issued };
      });

      // A stale request must not claim success for a newer login.
      if (applied && get().status === "authenticated" && get().failure === null) {
        set({ notice: "session_renewed" });
      }
    },

    async maintainBrowserSession() {
      const state = get();
      if (state.status !== "authenticated" || state.pending !== null || !client.hasBrowserSession())
        return;
      const persisted = storage.load();
      if (!persisted) return;
      const now = Date.now();
      const nearExpiry = Date.parse(persisted.expiresAt) - now <= browserActivityInterval;
      const interval = nearExpiry || state.failure ? 30_000 : browserActivityInterval;
      if (now - lastBrowserAttempt < interval) return;
      lastBrowserAttempt = now;
      set({ pending: "renew", failure: null });
      try {
        const issued = await client.restoreBrowserSession(persisted.sessionToken);
        if (storage.load()?.sessionToken !== persisted.sessionToken) return;
        applySession(set, storage, issued.sessionToken, issued);
      } catch (error) {
        if (storage.load()?.sessionToken !== persisted.sessionToken) return;
        const failure = toAuthFailure(error);
        if (failure.kind === "reauth_required" || Date.parse(persisted.expiresAt) <= Date.now()) {
          applySessionFailure(set, storage, error);
        } else {
          // A transient network failure must not discard an otherwise valid session.
          set({ failure, pending: null });
        }
      }
    },

    async changePassword(currentPassword, newPassword) {
      if (get().pending !== null) return;

      const persisted = storage.load();
      if (!persisted) {
        setUnauthenticated(set, createAuthFailure("reauth_required"));
        return;
      }

      set({ pending: "changePassword", failure: null, notice: null });

      try {
        await client.changePassword(persisted.sessionToken, {
          currentPassword,
          newPassword,
        });
      } catch (error) {
        const failure = toAuthFailure(error);

        if (failure.kind === "reauth_required") {
          storage.clear();
          setUnauthenticated(set, failure);
          return;
        }

        set({ failure, pending: null });
        return;
      }

      storage.clear();
      set({
        status: "unauthenticated",
        account: null,
        expiresAt: null,
        failure: null,
        notice: "password_changed",
        pending: null,
      });
    },

    async logout() {
      if (get().pending === "logout") return;

      restoreGeneration += 1;
      const persisted = storage.load();
      set({ pending: "logout", failure: null, notice: null });

      if (!persisted) {
        try {
          await client.logoutBrowserSession();
        } catch (error) {
          const failure = toAuthFailure(error);
          if (failure.kind !== "reauth_required") {
            set({ failure, pending: null });
            return;
          }
        }
        clearLocalSession(set, storage);
        return;
      }

      try {
        await client.logoutBrowserSession();
        await client.logout(persisted.sessionToken);
      } catch (error) {
        const failure = toAuthFailure(error);

        if (failure.kind !== "reauth_required") {
          set({ failure, pending: null });
          return;
        }
      }

      clearLocalSession(set, storage);
    },

    clearFailure() {
      set({ failure: null });
    },

    invalidateSession(sessionToken) {
      if (!sessionToken || storage.load()?.sessionToken !== sessionToken) return;
      storage.clear();
      setUnauthenticated(set, createAuthFailure("reauth_required"));
    },

    getSessionToken() {
      const session = storage.load();
      if (!session) return null;
      if (Date.parse(session.expiresAt) <= Date.now()) {
        get().invalidateSession(session.sessionToken);
        return null;
      }
      return session.sessionToken;
    },
  }));
}

async function runSessionOperation(
  set: StoreApi<AuthStoreState>["setState"],
  storage: SessionStorageAdapter,
  expectedToken: string,
  operation: () => Promise<{ sessionToken: string; session: CloudSession }>,
): Promise<boolean> {
  try {
    const { sessionToken, session } = await operation();
    if (storage.load()?.sessionToken !== expectedToken) return false;
    applySession(set, storage, sessionToken, session);
    return true;
  } catch (error) {
    if (storage.load()?.sessionToken !== expectedToken) return false;
    applySessionFailure(set, storage, error);
    return false;
  }
}

function setUnauthenticated(
  set: StoreApi<AuthStoreState>["setState"],
  failure: AuthFailure | null = null,
): void {
  set({
    status: "unauthenticated",
    account: null,
    expiresAt: null,
    failure,
    notice: null,
    pending: null,
  });
}

function applySession(
  set: StoreApi<AuthStoreState>["setState"],
  storage: SessionStorageAdapter,
  sessionToken: string,
  session: CloudSession,
  notice: AuthNotice | null = null,
): void {
  storage.save({
    sessionToken,
    expiresAt: session.expiresAt,
  });
  set({
    status: "authenticated",
    account: session.account,
    expiresAt: session.expiresAt,
    failure: null,
    notice,
    pending: null,
  });
}

function clearLocalSession(
  set: StoreApi<AuthStoreState>["setState"],
  storage: SessionStorageAdapter,
): void {
  storage.clear();
  setUnauthenticated(set);
}

function applySessionFailure(
  set: StoreApi<AuthStoreState>["setState"],
  storage: SessionStorageAdapter,
  error: unknown,
): void {
  const failure = toAuthFailure(error);

  if (failure.kind === "reauth_required") {
    storage.clear();
    setUnauthenticated(set, failure);
    return;
  }

  set({ status: "unavailable", failure, notice: null, pending: null });
}
