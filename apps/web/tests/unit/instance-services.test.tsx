import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ApplicationServiceCatalogEntry } from "@uichat-mira/cloud-auth-contracts";
import { mountPortal, storedSession } from "../helpers/render-portal";

const entry = (
  appId: string,
  origin: string,
  overrides: Partial<ApplicationServiceCatalogEntry> = {},
): ApplicationServiceCatalogEntry => ({
  appId,
  projectId: "fixture-mail",
  serviceId: "mail",
  name: "邮件服务",
  appName: "邮件应用",
  type: "mcp",
  protocol: { name: "mcp", version: "2026-07-28", endpoint: origin + "/mcp" },
  resource: origin + "/mcp",
  scopes: ["mail.read"],
  revision: 1,
  manifestRevision: 1,
  ...overrides,
});

function cardFor(panel: HTMLElement, appId: string): HTMLElement {
  const card = panel.querySelector<HTMLElement>(`[data-app-id="${appId}"]`);
  if (!card) throw new Error(`Expected application card ${appId}`);
  return card;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("instance service authorizations", () => {
  it("shows summary cards and revokes one exact service inside the detail dialog", async () => {
    const aMail = entry("app-fixture-a", "https://a.example");
    const aArchive = entry("app-fixture-a", "https://a.example", {
      serviceId: "archive",
      name: "归档服务",
      resource: "https://a.example/archive",
      protocol: { name: "mcp", version: "2026-07-28", endpoint: "https://a.example/archive" },
      scopes: ["archive.read"],
    });
    const bMail = entry("app-fixture-b", "https://b.example");
    let services = [aMail, aArchive, bMail];
    const confirmSpy = vi.spyOn(window, "confirm");
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url.endsWith("/revoke")) {
        expect(url).toBe("/v1/application-services/app-fixture-a/mail/revoke");
        expect(JSON.parse(String(init.body))).toEqual({
          resource: aMail.resource,
          expectedRevision: 1,
        });
        services = [aArchive, bMail];
        return Response.json({ revision: 2 });
      }
      return Response.json({ services });
    });
    vi.stubGlobal("fetch", fetcher);

    mountPortal({ path: "/account/services", session: storedSession });
    const panel = await screen.findByRole("region", { name: "已授权应用服务" });
    await waitFor(() =>
      expect(panel.querySelector('[data-app-id="app-fixture-a"]')).not.toBeNull(),
    );
    const cardA = cardFor(panel as HTMLElement, "app-fixture-a");
    const cardB = cardFor(panel as HTMLElement, "app-fixture-b");

    // Cards render summary only: no scopes or revoke actions inline.
    expect(within(cardA).getByText("2 个已授权服务")).toBeInTheDocument();
    expect(within(cardA).queryByText(/授权范围/)).not.toBeInTheDocument();
    expect(within(cardA).queryByRole("button", { name: "撤销服务" })).not.toBeInTheDocument();
    expect(within(cardA).queryByRole("button", { name: "解除应用授权" })).not.toBeInTheDocument();

    fireEvent.click(
      within(cardA).getByRole("button", {
        name: "查看详情：邮件应用（app-fixture-a）",
      }),
    );
    const detailDialog = await screen.findByRole("dialog", { name: "邮件应用" });
    expect(within(detailDialog).getByText("邮件服务")).toBeInTheDocument();
    expect(within(detailDialog).getByText("归档服务")).toBeInTheDocument();
    expect(within(detailDialog).getByText("授权范围：mail.read")).toBeInTheDocument();

    fireEvent.click(within(detailDialog).getAllByRole("button", { name: "撤销服务" })[0]!);
    const confirmDialog = await screen.findByRole("dialog", {
      name: "撤销“邮件服务”服务授权？",
    });
    expect(within(detailDialog).getByText("邮件服务")).toBeInTheDocument();
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "确认撤销" }));

    // Detail dialog refreshes in place; revoking one service keeps the app card.
    await waitFor(() =>
      expect(within(detailDialog).queryByText("邮件服务")).not.toBeInTheDocument(),
    );
    expect(within(detailDialog).getByText("归档服务")).toBeInTheDocument();
    expect(cardFor(panel as HTMLElement, "app-fixture-a")).toBeTruthy();
    expect(within(cardB).getByText("邮件服务")).toBeInTheDocument();
    expect(confirmSpy).not.toHaveBeenCalled();
  });

  it("revokes an application once at the application level and removes all of its services", async () => {
    const aMail = entry("app-fixture-a", "https://a.example");
    const aArchive = entry("app-fixture-a", "https://a.example", {
      serviceId: "archive",
      name: "归档服务",
      resource: "https://a.example/archive",
      protocol: { name: "mcp", version: "2026-07-28", endpoint: "https://a.example/archive" },
    });
    const bMail = entry("app-fixture-b", "https://b.example");
    let services = [aMail, aArchive, bMail];
    const confirmSpy = vi.spyOn(window, "confirm");
    const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === "POST" && url.includes("/application-authorizations/")) {
        expect(url).toBe("/v1/account/application-authorizations/app-fixture-a/revoke");
        services = [bMail];
        return new Response(null, { status: 204 });
      }
      return Response.json({ services });
    });
    vi.stubGlobal("fetch", fetcher);

    mountPortal({ path: "/account/services", session: storedSession });
    const panel = await screen.findByRole("region", { name: "已授权应用服务" });
    await waitFor(() =>
      expect(panel.querySelector('[data-app-id="app-fixture-a"]')).not.toBeNull(),
    );

    fireEvent.click(
      within(cardFor(panel as HTMLElement, "app-fixture-a")).getByRole("button", {
        name: "查看详情：邮件应用（app-fixture-a）",
      }),
    );
    let detailDialog = await screen.findByRole("dialog", { name: "邮件应用" });
    fireEvent.click(within(detailDialog).getByRole("button", { name: "解除应用授权" }));
    const cancelDialog = await screen.findByRole("dialog", {
      name: "解除“邮件应用”的全部授权？",
    });
    fireEvent.click(within(cancelDialog).getByRole("button", { name: "取消" }));
    detailDialog = screen.getByRole("dialog", { name: "邮件应用" });
    expect(within(detailDialog).getByText("邮件服务")).toBeInTheDocument();
    expect(within(detailDialog).getByText("归档服务")).toBeInTheDocument();

    fireEvent.click(within(detailDialog).getByRole("button", { name: "解除应用授权" }));
    const confirmDialog = await screen.findByRole("dialog", {
      name: "解除“邮件应用”的全部授权？",
    });
    fireEvent.click(within(confirmDialog).getByRole("button", { name: "确认解除" }));

    await waitFor(() => expect(panel.querySelector('[data-app-id="app-fixture-a"]')).toBeNull());
    expect(panel.querySelector('[data-app-id="app-fixture-b"]')).not.toBeNull();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(confirmSpy).not.toHaveBeenCalled();
  });
});
