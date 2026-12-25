import { useState } from "react";
import type { ApplicationServiceCatalogEntry } from "@uichat-mira/cloud-auth-contracts";
import { useAuthSession } from "@/lib/auth/context";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { Section, SectionHead } from "@/components/ui/section";
import {
  AuthorizedAppDialog,
  applicationServiceSummary,
  pickApplicationIconUrl,
  type ApplicationAuthorization,
} from "@/components/authorized-app-dialog";
import { ApplicationBrandIcon } from "@/components/application-brand-icon";
import { ApplicationRequestError, createApplicationClient } from "@/lib/applications/client";
import { useInstanceServices } from "@/lib/applications/use-instance-services";

function groupByApplication(
  services: ApplicationServiceCatalogEntry[],
): ApplicationAuthorization[] {
  const groups = new Map<string, ApplicationAuthorization>();
  for (const service of services) {
    const current = groups.get(service.appId);
    if (current) {
      current.services.push(service);
      continue;
    }
    groups.set(service.appId, {
      appId: service.appId,
      appName: service.appName,
      projectId: service.projectId,
      services: [service],
    });
  }
  return [...groups.values()];
}

/**
 * Real account authorizations from the V1 catalog. Summary cards keep the list
 * compact; scopes, endpoints and revocation actions live in the detail dialog.
 */
export function InstanceServices() {
  const { account } = useAuthSession();
  return <InstanceServicesForAccount key={account?.id ?? "none"} />;
}

function InstanceServicesForAccount() {
  const { getSessionToken, invalidateSession } = useAuthSession();
  const { services, error: readError, refresh } = useInstanceServices();
  const [client] = useState(createApplicationClient);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [selectedAppId, setSelectedAppId] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<
    | { kind: "service"; service: ApplicationServiceCatalogEntry }
    | { kind: "application"; application: ApplicationAuthorization }
    | null
  >(null);

  const failure = error || readError;
  const applications = services ? groupByApplication(services) : null;
  // Derive from live catalog so single-service revocation updates the dialog in
  // place and revoking the last service closes it automatically.
  const selectedApplication =
    applications?.find((application) => application.appId === selectedAppId) ?? null;

  async function performRevocation(
    action: (token: string) => Promise<unknown>,
    successNotice: string,
  ) {
    if (busy) return;
    const token = getSessionToken();
    if (!token) return;

    setBusy(true);
    setError("");
    setNotice("");
    try {
      await action(token);
      if (token !== getSessionToken()) return;
      setNotice(successNotice);
      await refresh();
    } catch (failure) {
      if (token !== getSessionToken()) return;
      if (failure instanceof ApplicationRequestError && failure.status === 401)
        invalidateSession(token);
      await refresh();
      if (token === getSessionToken()) setError("撤权未确认成功，请核对最新授权状态。");
    } finally {
      setBusy(false);
    }
  }

  function revokeService(service: ApplicationServiceCatalogEntry) {
    return performRevocation((token) => client.revokeService(token, service), "服务授权已撤销。");
  }

  function revokeApplication(application: ApplicationAuthorization) {
    return performRevocation(
      (token) => client.revokeApplication(token, application.appId),
      "应用授权已解除。",
    );
  }

  return (
    <Section labelledBy="authorized-services">
      <SectionHead
        id="authorized-services"
        title="已授权应用服务"
        caption="来自你主动登录的应用实例，与应用所有权分开管理。点击卡片查看服务与授权范围。"
        action={
          <Button variant="outline" disabled={busy} onClick={() => void refresh()}>
            刷新授权
          </Button>
        }
      />

      {failure && <Notice tone="danger">{failure}</Notice>}
      {notice && <Notice tone="success">{notice}</Notice>}
      {applications === null && !failure && (
        <p className="console-section-caption">正在读取授权…</p>
      )}
      {applications?.length === 0 && !failure && (
        <p className="console-section-caption">
          尚无已授权应用服务。在你的应用里主动 OAuth 登录 Mira ID 后，授权会出现在这里。
        </p>
      )}

      {applications && applications.length > 0 ? (
        <div className="application-card-grid">
          {applications.map((application) => {
            const iconUrl = pickApplicationIconUrl(application);
            return (
              <Card
                key={application.appId}
                className="application-card"
                data-app-id={application.appId}
              >
                <button
                  type="button"
                  className="application-card-open"
                  aria-label={`查看详情：${application.appName}（${application.appId}）`}
                  onClick={() => setSelectedAppId(application.appId)}
                >
                  <span className="application-card-top">
                    <ApplicationBrandIcon
                      appId={application.appId}
                      name={application.appName}
                      {...(iconUrl ? { iconUrl } : {})}
                    />
                    <span className="application-card-title-group">
                      <span className="application-card-name-row">
                        <span className="application-card-name" title={application.appName}>
                          {application.appName}
                        </span>
                        <Badge tone="success">已授权</Badge>
                      </span>
                      <span className="application-card-origin" title={application.appId}>
                        {application.projectId}
                      </span>
                    </span>
                  </span>
                  <span className="application-card-description">
                    {applicationServiceSummary(application)}
                  </span>
                  <span className="application-card-meta">
                    <span>{application.services.length} 个已授权服务</span>
                    <span className="application-card-more">详情 →</span>
                  </span>
                </button>
              </Card>
            );
          })}
        </div>
      ) : null}

      {selectedApplication ? (
        <AuthorizedAppDialog
          application={selectedApplication}
          busy={busy}
          onClose={() => setSelectedAppId(null)}
          onRevokeService={(service) => setPendingConfirm({ kind: "service", service })}
          onRevokeApplication={() =>
            setPendingConfirm({ kind: "application", application: selectedApplication })
          }
        />
      ) : null}

      {pendingConfirm ? (
        <ConfirmDialog
          title={
            pendingConfirm.kind === "service"
              ? `撤销“${pendingConfirm.service.name}”服务授权？`
              : `解除“${pendingConfirm.application.appName}”的全部授权？`
          }
          description={
            pendingConfirm.kind === "service"
              ? "撤销后不再出现在已授权服务中，已签发的短期凭据可能在到期前仍有效。确定撤销？"
              : "解除后将撤销该应用的全部服务授权及登录会话，再次使用须主动登录。确定解除？"
          }
          confirmLabel={pendingConfirm.kind === "service" ? "确认撤销" : "确认解除"}
          tone="destructive"
          onCancel={() => setPendingConfirm(null)}
          onConfirm={() => {
            const target = pendingConfirm;
            setPendingConfirm(null);
            if (target.kind === "service") void revokeService(target.service);
            else void revokeApplication(target.application);
          }}
        />
      ) : null}
    </Section>
  );
}
