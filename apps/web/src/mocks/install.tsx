import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import {
  clearPersistedMockSession,
  MOCK_SCENARIO_STORAGE_KEY,
  resolveInitialMockScenario,
  stripMockQueryParam,
  writeMockCsrfCookie,
  type MockScenario,
} from "./config";
import { MockDevPanel } from "./panel";
import {
  createMockRuntime,
  handleMockRequest,
  resetMockRuntimeData,
  type MockRequest,
  type MockRuntime,
} from "./server";

declare global {
  interface Window {
    __MIRA_DEV_MOCK_INSTALLED__?: boolean;
  }
}

function latencyFor(scenario: MockScenario, pathname: string): number {
  if (scenario === "slow") {
    return pathname.startsWith("/v1/auth/") ? 450 : 2200;
  }
  return 120 + (pathname.length % 6) * 25;
}

function sleep(ms: number, signal: AbortSignal | null | undefined): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("Aborted", "AbortError"));
      return;
    }
    const onAbort = () => {
      window.clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };
    const timer = window.setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

async function parseRequestBody(input: RequestInfo | URL, init?: RequestInit): Promise<unknown> {
  const raw = init?.body;
  try {
    if (typeof raw === "string") return JSON.parse(raw) as unknown;
    if (raw instanceof URLSearchParams) {
      const result: Record<string, string> = {};
      raw.forEach((value, key) => {
        result[key] = value;
      });
      return result;
    }
    if (raw instanceof Blob) return JSON.parse(await raw.text()) as unknown;
    if (input instanceof Request && raw === undefined) {
      const text = await input.clone().text();
      return text ? (JSON.parse(text) as unknown) : undefined;
    }
  } catch {
    return undefined;
  }
  return undefined;
}

export function installDevMocks(): void {
  if (!import.meta.env.DEV || typeof window === "undefined") return;
  if (window.__MIRA_DEV_MOCK_INSTALLED__) return;

  const scenario = resolveInitialMockScenario(window.location.search, window.sessionStorage);
  if (scenario === null) return;

  window.__MIRA_DEV_MOCK_INSTALLED__ = true;

  // A mock session left in this tab is mock-issued and must not outlive the switch.
  writeMockCsrfCookie(scenario !== "unauth");
  clearPersistedMockSession(window.sessionStorage);
  stripMockQueryParam();

  const runtime: MockRuntime = createMockRuntime(scenario);
  const realFetch = window.fetch.bind(window);

  const mockFetch: typeof fetch = async (input, init) => {
    const rawUrl =
      input instanceof Request ? input.url : input instanceof URL ? input.href : String(input);
    const url = new URL(rawUrl, window.location.origin);

    // Only intercept same-origin requests; anything else uses real fetch.
    if (url.origin !== window.location.origin) {
      return realFetch(input, init);
    }

    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    const request: MockRequest = {
      method,
      pathname: url.pathname,
      searchParams: url.searchParams,
      body: await parseRequestBody(input, init),
    };

    const reply = handleMockRequest(runtime, request);
    if (reply === null) {
      return realFetch(input, init);
    }

    if (reply.effect === "signed-in") writeMockCsrfCookie(true);
    if (reply.effect === "signed-out") writeMockCsrfCookie(false);

    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);
    await sleep(latencyFor(runtime.scenario, url.pathname), signal);

    const payload =
      reply.body === undefined
        ? null
        : typeof reply.body === "string"
          ? reply.body
          : JSON.stringify(reply.body);

    return new Response(payload, {
      status: reply.status,
      headers: { "content-type": "application/json; charset=utf-8" },
    });
  };

  window.fetch = mockFetch;
  globalThis.fetch = mockFetch;

  mountPanel(runtime);
}

function mountPanel(runtime: MockRuntime): void {
  const host = document.createElement("div");
  host.setAttribute("data-mira-dev-mock-host", "true");
  document.body.appendChild(host);

  const switchScenario = (next: MockScenario) => {
    window.sessionStorage.setItem(MOCK_SCENARIO_STORAGE_KEY, next);
    window.location.reload();
  };

  const exitMock = () => {
    window.sessionStorage.removeItem(MOCK_SCENARIO_STORAGE_KEY);
    writeMockCsrfCookie(false);
    clearPersistedMockSession(window.sessionStorage);
    const url = new URL(window.location.href);
    url.searchParams.set("mock", "0");
    window.location.href = url.pathname + url.search + url.hash;
  };

  const root = createRoot(host);
  root.render(
    <StrictMode>
      <MockDevPanel
        scenario={runtime.scenario}
        onSwitchScenario={switchScenario}
        onResetData={() => resetMockRuntimeData(runtime)}
        onExitMock={exitMock}
      />
    </StrictMode>,
  );
}
