import { useEffect, useId, useRef, useState, type SyntheticEvent } from "react";
import type { OwnedApplicationInstance } from "@uichat-mira/cloud-auth-contracts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Facts } from "@/components/ui/facts";
import { ApplicationBrandIcon } from "./application-brand-icon";

interface ApplicationDetailDialogProps {
  application: OwnedApplicationInstance;
  iconKey: string;
  busy: boolean;
  onClose(): void;
  onToggleStatus(): void;
  onRemove(): void;
}

/**
 * All application details and management actions live inside this modal so the
 * list page stays a compact grid of logos, names and short summaries.
 */
export function ApplicationDetailDialog({
  application,
  iconKey,
  busy,
  onClose,
  onToggleStatus,
  onRemove,
}: ApplicationDetailDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const captionId = useId();
  const [copyStatus, setCopyStatus] = useState("");
  const services = application.manifest.services;
  const disabled = application.disabledAt !== null;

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

  async function copyAppId() {
    try {
      await navigator.clipboard.writeText(application.appId);
      setCopyStatus("APP_ID 已复制");
    } catch {
      setCopyStatus("无法自动复制，请手动选择复制");
    }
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
            key={iconKey}
            appId={application.appId}
            name={application.manifest.name}
            {...(application.manifest.iconUrl ? { iconUrl: application.manifest.iconUrl } : {})}
          />
          <div className="application-detail-title-block">
            <div className="application-detail-title-row">
              <h2 id={titleId}>{application.manifest.name}</h2>
              <Badge tone={disabled ? "neutral" : "success"}>
                {disabled ? "已停用" : "已启用"}
              </Badge>
            </div>
            <p id={captionId} className="cloud-dialog-caption">
              {application.manifest.description || "暂无应用描述"}
            </p>
          </div>
        </div>
        <button
          type="button"
          className="cloud-dialog-close"
          aria-label="关闭应用详情"
          onClick={onClose}
        >
          ×
        </button>
      </div>

      <div className="application-detail-body">
        <section aria-label="应用基本信息">
          <h3 className="application-detail-section-title">基本信息</h3>
          <Facts
            items={[
              { label: "应用地址", value: application.origin, breakAll: true },
              {
                label: "APP_ID",
                value: (
                  <span className="application-copy-field">
                    <span className="cloud-mono">{application.appId}</span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => void copyAppId()}
                    >
                      复制
                    </Button>
                    {copyStatus ? (
                      <span className="application-copy-status" role="status">
                        {copyStatus}
                      </span>
                    ) : null}
                  </span>
                ),
                breakAll: true,
              },
              {
                label: "Project ID",
                value: application.manifest.projectId,
                mono: true,
                breakAll: true,
              },
              {
                label: "Manifest 版本",
                value: String(application.manifest.manifestRevision),
              },
              {
                label: "OAuth 回调",
                value: (
                  <ul className="application-callback-list">
                    {application.manifest.oauth.redirectUris.map((uri) => (
                      <li key={uri}>{uri}</li>
                    ))}
                  </ul>
                ),
              },
            ]}
          />
        </section>

        <section aria-label="自动发现的服务">
          <h3 className="application-detail-section-title">自动发现的服务（{services.length}）</h3>
          {services.length === 0 ? (
            <p className="console-section-caption">这个实例当前没有声明服务。</p>
          ) : (
            <div className="cloud-application-service-list">
              {services.map((service) => (
                <div className="cloud-service-row" key={service.serviceId}>
                  <div className="cloud-service-row-head">
                    <span className="cloud-service-name">{service.name}</span>
                    <span className="cloud-service-pill">{service.type}</span>
                  </div>
                  {service.description ? (
                    <p className="cloud-service-description">{service.description}</p>
                  ) : null}
                  <p className="cloud-service-detail break-all">
                    {service.protocol.name} · {service.protocol.version} ·{" "}
                    {service.protocol.endpoint}
                  </p>
                  <p className="cloud-service-detail break-all">{service.resource}</p>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <div className="cloud-dialog-footer application-detail-footer">
        <Button asChild variant="outline">
          <a href={application.manifest.homeUrl} target="_blank" rel="noopener noreferrer">
            访问
          </a>
        </Button>
        <Button type="button" variant="outline" onClick={onClose}>
          关闭
        </Button>
        <Button type="button" variant="outline" disabled={busy} onClick={onToggleStatus}>
          {disabled ? "启用" : "停用"}
        </Button>
        <Button type="button" variant="destructive" disabled={busy} onClick={onRemove}>
          移除
        </Button>
      </div>
    </dialog>
  );
}
