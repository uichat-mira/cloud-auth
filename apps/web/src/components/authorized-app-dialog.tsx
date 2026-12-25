import { useEffect, useId, useRef, type SyntheticEvent } from "react";
import type { ApplicationServiceCatalogEntry } from "@uichat-mira/cloud-auth-contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Facts } from "@/components/ui/facts";
import { ApplicationBrandIcon } from "./application-brand-icon";

export interface ApplicationAuthorization {
  appId: string;
  appName: string;
  projectId: string;
  services: ApplicationServiceCatalogEntry[];
}

export function pickApplicationIconUrl(
  application: Pick<ApplicationAuthorization, "services">,
): string | undefined {
  return application.services.find((service) => service.appIconUrl)?.appIconUrl;
}

export function applicationServiceSummary(
  application: Pick<ApplicationAuthorization, "services">,
): string {
  if (application.services.length === 0) return "当前没有已授权服务";
  return application.services.map((service) => service.name).join("、");
}

interface AuthorizedAppDialogProps {
  application: ApplicationAuthorization;
  busy: boolean;
  onClose(): void;
  onRevokeService(service: ApplicationServiceCatalogEntry): void;
  onRevokeApplication(): void;
}

/**
 * Detail view for one application's authorized services. Mirrors
 * ApplicationDetailDialog's shell so 我的应用 and 关联服务 share one layout.
 */
export function AuthorizedAppDialog({
  application,
  busy,
  onClose,
  onRevokeService,
  onRevokeApplication,
}: AuthorizedAppDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const iconUrl = pickApplicationIconUrl(application);
  const services = application.services;

  useEffect(() => {
    const element = dialogRef.current;
    if (!element) return;
    if (typeof element.showModal === "function") element.showModal();
    else element.setAttribute("open", "");
    return () => {
      if (typeof element.close === "function" && element.open) element.close();
      else element.removeAttribute("open");
    };
  }, []);

  function handleCancel(event: SyntheticEvent<HTMLDialogElement>) {
    event.preventDefault();
    onClose();
  }

  return (
    <dialog
      ref={dialogRef}
      className="cloud-dialog application-detail-dialog"
      aria-labelledby={titleId}
      onCancel={handleCancel}
      onClick={(event) => {
        if (event.target !== event.currentTarget) return;
        const bounds = event.currentTarget.getBoundingClientRect();
        if (
          event.clientX < bounds.left ||
          event.clientX > bounds.right ||
          event.clientY < bounds.top ||
          event.clientY > bounds.bottom
        ) {
          onClose();
        }
      }}
    >
      <div className="cloud-dialog-head application-detail-head">
        <div className="application-detail-identity">
          <ApplicationBrandIcon
            appId={application.appId}
            name={application.appName}
            {...(iconUrl ? { iconUrl } : {})}
          />
          <div className="application-detail-title-block">
            <div className="application-detail-title-row">
              <h2 id={titleId}>{application.appName}</h2>
              <Badge tone="success">已授权</Badge>
            </div>
            <p className="cloud-dialog-caption">
              {services.length} 个已授权服务 · {application.projectId}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="cloud-dialog-close"
          aria-label="关闭授权详情"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="application-detail-body">
        <section aria-label="应用授权信息">
          <h3 className="application-detail-section-title">授权信息</h3>
          <Facts
            items={[
              { label: "APP_ID", value: application.appId, mono: true, breakAll: true },
              { label: "Project ID", value: application.projectId, mono: true, breakAll: true },
              { label: "已授权服务", value: `${services.length} 个` },
            ]}
          />
        </section>

        <section aria-label="服务与授权范围">
          <h3 className="application-detail-section-title">服务与授权范围（{services.length}）</h3>
          {services.length === 0 ? (
            <p className="console-section-caption">该应用当前没有已授权服务。</p>
          ) : (
            <div className="authorized-service-detail-list">
              {services.map((service) => (
                <div
                  className="authorized-service-detail-item"
                  key={JSON.stringify([service.appId, service.serviceId, service.resource])}
                >
                  <div className="cloud-service-row-head">
                    <span className="cloud-service-name">{service.name}</span>
                    <div className="authorized-service-item-actions">
                      <span className="cloud-service-pill">{service.type}</span>
                      <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        disabled={busy}
                        onClick={() => onRevokeService(service)}
                      >
                        撤销服务
                      </Button>
                    </div>
                  </div>
                  {service.description ? (
                    <p className="cloud-service-description">{service.description}</p>
                  ) : null}
                  <p className="cloud-service-detail break-all">
                    {service.protocol.name} · {service.protocol.version} · {service.resource}
                  </p>
                  <p className="cloud-service-detail break-all">
                    {service.scopes.length
                      ? "授权范围：" + service.scopes.join("、")
                      : "未声明授权范围"}
                  </p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="cloud-dialog-footer application-detail-footer">
        <Button type="button" variant="outline" onClick={onClose}>
          关闭
        </Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={onRevokeApplication}>
          解除应用授权
        </Button>
      </div>
    </dialog>
  );
}
