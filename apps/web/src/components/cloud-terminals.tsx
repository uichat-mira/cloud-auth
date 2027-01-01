import { useEffect, useState } from "react";
import type { OwnedTerminal } from "@uichat-mira/cloud-auth-contracts";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Notice } from "@/components/ui/notice";
import { Section, SectionHead } from "@/components/ui/section";
import { ApplicationRequestError, createApplicationClient } from "@/lib/applications/client";
import { useAuthSession } from "@/lib/auth/context";
import { formatExpiry } from "@/lib/format";

export function CloudTerminals() {
  const { getSessionToken, invalidateSession } = useAuthSession();
  const [client] = useState(createApplicationClient);
  const [terminals, setTerminals] = useState<OwnedTerminal[]>([]);
  const [target, setTarget] = useState<OwnedTerminal | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [retry, setRetry] = useState(0);

  useEffect(() => {
    const token = getSessionToken();
    if (!token) return;
    let active = true;
    void client.cloudTerminals(token).then(
      (data) => {
        if (!active || token !== getSessionToken()) return;
        setTerminals(data.terminals);
        setError("");
      },
      (failure) => {
        if (!active || token !== getSessionToken()) return;
        if (failure instanceof ApplicationRequestError && failure.status === 401) {
          invalidateSession(token);
        } else {
          setError("暂时无法读取云端终端。");
        }
      },
    );
    return () => {
      active = false;
    };
  }, [client, getSessionToken, invalidateSession, retry]);

  async function revoke() {
    const token = getSessionToken();
    if (!token || !target || busy) return;
    setBusy(true);
    try {
      await client.revokeTerminal(token, target.terminalId);
      if (token !== getSessionToken()) return;
      setTerminals((items) => items.filter((item) => item.terminalId !== target.terminalId));
    } catch (failure) {
      if (token !== getSessionToken()) return;
      if (failure instanceof ApplicationRequestError && failure.status === 401) {
        invalidateSession(token);
      } else {
        setError("尚未确认撤销结果，请重新读取终端列表。");
      }
    } finally {
      setBusy(false);
      setTarget(null);
    }
  }

  if (!terminals.length && !error) return null;
  return (
    <Section labelledBy="security-cloud">
      <SectionHead
        id="security-cloud"
        title="云端终端"
        caption="退出浏览器后，离线托管仍会继续。你可以单独撤销每次托管或登录。"
      />
      {error && (
        <Notice tone="warning">
          {error}
          <Button size="sm" variant="outline" onClick={() => setRetry((n) => n + 1)}>
            重新读取
          </Button>
        </Notice>
      )}
      {terminals.map((item) => (
        <div className="cloud-row" key={item.terminalId}>
          <span className="cloud-row-copy">
            <strong>
              {item.displayName} · {item.purpose === "offline" ? "离线托管" : "交互登录"}
            </strong>
            <small>
              {formatExpiry(item.createdAt)} 开始 · {formatExpiry(item.expiresAt)} 到期
            </small>
          </span>
          <Button
            size="sm"
            variant="outline"
            disabled={!!error || busy}
            onClick={() => setTarget(item)}
          >
            {item.purpose === "offline" ? "撤销托管" : "结束登录"}
          </Button>
        </div>
      ))}
      {target && (
        <ConfirmDialog
          title={`撤销“${target.displayName}”的${target.purpose === "offline" ? "离线托管" : "交互登录"}？`}
          description="此终端将无法续期或领取新的服务凭据。已签发的短期凭据可能在到期前仍有效。其他终端和服务授权不受影响。"
          confirmLabel="确认撤销"
          tone="destructive"
          busy={busy}
          onCancel={() => setTarget(null)}
          onConfirm={() => void revoke()}
        />
      )}
    </Section>
  );
}
