/**
 * Dev-only mock configuration.
 *
 * Activated by `?mock=1` (or `?mock=<scenario>`) and remembered in tab-scoped
 * `sessionStorage`, so closing the tab or choosing "退出 Mock" returns to the
 * real API without editing `.env` or restarting anything.
 */
import { DEFAULT_STORAGE_KEY } from "@/lib/auth/session-storage";

export const MOCK_SCENARIOS = [
  "rich",
  "empty",
  "stress",
  "slow",
  "error",
  "expired",
  "unauth",
] as const;

export type MockScenario = (typeof MOCK_SCENARIOS)[number];

export const MOCK_SCENARIO_META: Record<MockScenario, { label: string; hint: string }> = {
  rich: { label: "丰富数据", hint: "多台设备/Host、4 个应用、授权服务、Agent 计划与 DC 运行态" },
  empty: { label: "空状态", hint: "设备、Host、应用、授权服务、计划均为 0 条" },
  stress: { label: "极限数据", hint: "超长名称、大量设备/应用/服务/权限项的排版压力" },
  slow: { label: "慢网络", hint: "数据请求延迟约 2.2s，便于观察骨架屏与加载态" },
  error: { label: "接口报错", hint: "已登录，但数据接口返回 503，测试错误提示与重试" },
  expired: { label: "会话过期", hint: "先进控制台，随后数据请求返回 401 触发会话失效处理" },
  unauth: { label: "未登录", hint: "初始未登录；任意账号密码即可登录并看到丰富数据" },
};

export const MOCK_SCENARIO_STORAGE_KEY = "mira.dev-mock.scenario.v1";
const MOCK_CSRF_COOKIE_NAME = "mira_browser_csrf";
/** 43 base64url characters, matching `readBrowserCsrfCookie()` in auth/client.ts. */
const MOCK_CSRF_COOKIE_VALUE = "mockcsrf_" + "0".repeat(34);

function isMockScenario(value: string | null): value is MockScenario {
  return value !== null && (MOCK_SCENARIOS as readonly string[]).includes(value);
}

export function resolveInitialMockScenario(search: string, storage: Storage): MockScenario | null {
  const url = new URLSearchParams(search);
  const raw = url.get("mock");

  if (raw === "0" || raw === "off" || raw === "false") {
    storage.removeItem(MOCK_SCENARIO_STORAGE_KEY);
    return null;
  }

  if (raw !== null) {
    const next = isMockScenario(raw)
      ? raw
      : isMockScenario(storage.getItem(MOCK_SCENARIO_STORAGE_KEY))
        ? (storage.getItem(MOCK_SCENARIO_STORAGE_KEY) as MockScenario)
        : "rich";
    storage.setItem(MOCK_SCENARIO_STORAGE_KEY, next);
    return next;
  }

  const stored = storage.getItem(MOCK_SCENARIO_STORAGE_KEY);
  return isMockScenario(stored) ? stored : null;
}

export function stripMockQueryParam(): void {
  const url = new URL(window.location.href);
  if (!url.searchParams.has("mock")) return;
  url.searchParams.delete("mock");
  window.history.replaceState(null, "", url.pathname + url.search + url.hash);
}

export function writeMockCsrfCookie(enabled: boolean): void {
  if (enabled) {
    document.cookie = `${MOCK_CSRF_COOKIE_NAME}=${MOCK_CSRF_COOKIE_VALUE}; path=/; SameSite=Lax`;
  } else {
    document.cookie = `${MOCK_CSRF_COOKIE_NAME}=; path=/; Max-Age=0; SameSite=Lax`;
  }
}

/** Remove only a mock-issued bearer from sessionStorage, never a real session. */
export function clearPersistedMockSession(storage: Storage): void {
  const raw = storage.getItem(DEFAULT_STORAGE_KEY);
  if (!raw) return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (
      parsed !== null &&
      typeof parsed === "object" &&
      "sessionToken" in parsed &&
      typeof (parsed as { sessionToken: unknown }).sessionToken === "string" &&
      (parsed as { sessionToken: string }).sessionToken.startsWith("mock_session_")
    ) {
      storage.removeItem(DEFAULT_STORAGE_KEY);
    }
  } catch {
    // Ignore malformed storage written by someone else.
  }
}
