import { useState, type CSSProperties } from "react";
import { MOCK_SCENARIO_META, MOCK_SCENARIOS, type MockScenario } from "./config";

interface MockDevPanelProps {
  scenario: MockScenario;
  onSwitchScenario(next: MockScenario): void;
  onResetData(): void;
  onExitMock(): void;
}

const NAV_ITEMS: { label: string; to: string }[] = [
  { label: "首页", to: "/" },
  { label: "我的账户", to: "/account" },
  { label: "设备与授权", to: "/account/devices" },
  { label: "我的应用", to: "/account/applications" },
  { label: "关联服务", to: "/account/services" },
  { label: "账户安全", to: "/account/security" },
  { label: "Cloud Agent", to: "/account/services/cloud-agent" },
  { label: "DC 控制台", to: "/account/services/dc" },
];

const styles: Record<string, CSSProperties> = {
  wrap: {
    position: "fixed",
    right: 16,
    bottom: 16,
    zIndex: 2147483000,
    fontFamily: '-apple-system, BlinkMacSystemFont, "PingFang SC", "Segoe UI", sans-serif',
    color: "#151a2c",
    fontSize: 12,
    lineHeight: 1.5,
  },
  pill: {
    display: "flex",
    alignItems: "center",
    gap: 8,
    padding: "8px 14px",
    borderRadius: 999,
    border: "1px solid #151a2c",
    background: "#151a2c",
    color: "#ffffff",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 600,
    boxShadow: "0 8px 24px rgba(21, 26, 44, 0.24)",
    marginLeft: "auto",
  },
  card: {
    width: 320,
    maxHeight: "min(78vh, 680px)",
    overflowY: "auto",
    background: "#ffffff",
    border: "1px solid rgba(21, 26, 44, 0.18)",
    borderRadius: 14,
    boxShadow: "0 16px 48px rgba(21, 26, 44, 0.2)",
    padding: 14,
  },
  head: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    marginBottom: 10,
  },
  title: { fontWeight: 700, fontSize: 13 },
  closeBtn: {
    border: "none",
    background: "transparent",
    color: "#5b6072",
    cursor: "pointer",
    fontSize: 16,
    padding: "0 4px",
  },
  label: { fontSize: 11, fontWeight: 600, color: "#5b6072", margin: "10px 0 6px" },
  grid: { display: "grid", gridTemplateColumns: "1fr 1fr", gap: 6 },
  scenarioBtn: {
    textAlign: "left",
    padding: "6px 9px",
    borderRadius: 8,
    border: "1px solid rgba(21, 26, 44, 0.16)",
    background: "#ffffff",
    color: "#151a2c",
    cursor: "pointer",
    fontSize: 12,
    fontWeight: 500,
  },
  scenarioBtnActive: {
    background: "rgba(21, 26, 44, 0.08)",
    borderColor: "#151a2c",
    fontWeight: 700,
  },
  hint: {
    margin: "8px 0 0",
    fontSize: 11,
    color: "#5b6072",
    background: "rgba(21, 26, 44, 0.04)",
    padding: "6px 8px",
    borderRadius: 8,
  },
  navGrid: { display: "flex", flexWrap: "wrap", gap: 5 },
  navLink: {
    display: "inline-block",
    padding: "3px 8px",
    borderRadius: 6,
    background: "rgba(21, 26, 44, 0.06)",
    color: "#151a2c",
    textDecoration: "none",
    fontSize: 11,
    cursor: "pointer",
  },
  footerRow: { display: "flex", gap: 6, marginTop: 12 },
  actionBtn: {
    flex: 1,
    padding: "6px 8px",
    borderRadius: 8,
    border: "1px solid rgba(21, 26, 44, 0.2)",
    background: "#ffffff",
    color: "#151a2c",
    cursor: "pointer",
    fontSize: 11,
    fontWeight: 600,
  },
  exitBtn: {
    flex: 1,
    padding: "6px 8px",
    borderRadius: 8,
    border: "1px solid #b42318",
    background: "#fff5f4",
    color: "#b42318",
    cursor: "pointer",
    fontSize: 11,
    fontWeight: 600,
  },
  footnote: { margin: "8px 0 0", fontSize: 10, color: "#7a7f91" },
  toast: { marginTop: 8, fontSize: 11, color: "#067647" },
};

export function MockDevPanel(props: MockDevPanelProps) {
  const [open, setOpen] = useState(false);
  const [resetTick, setResetTick] = useState(0);
  const meta = MOCK_SCENARIO_META[props.scenario];

  if (!open) {
    return (
      <div style={styles.wrap}>
        <button type="button" style={styles.pill} onClick={() => setOpen(true)}>
          <span aria-hidden="true">●</span> Mock 数据 · {meta.label}
        </button>
      </div>
    );
  }

  return (
    <div style={styles.wrap} data-mira-mock-panel>
      <section style={styles.card} aria-label="Mock 假数据控制台">
        <div style={styles.head}>
          <span style={styles.title}>🧪 Mock 假数据面板（仅本地开发）</span>
          <button
            type="button"
            style={styles.closeBtn}
            onClick={() => setOpen(false)}
            aria-label="收起面板"
          >
            ×
          </button>
        </div>

        <p style={styles.label}>场景切换（切换后自动刷新页面）</p>
        <div style={styles.grid}>
          {MOCK_SCENARIOS.map((key) => {
            const active = key === props.scenario;
            return (
              <button
                key={key}
                type="button"
                style={{ ...styles.scenarioBtn, ...(active ? styles.scenarioBtnActive : {}) }}
                onClick={() => {
                  if (!active) props.onSwitchScenario(key);
                }}
              >
                {MOCK_SCENARIO_META[key].label}
              </button>
            );
          })}
        </div>
        <p style={styles.hint}>{meta.hint}</p>

        <p style={styles.label}>页面直达（不刷新页面，保留内存中的操作结果）</p>
        <div style={styles.navGrid}>
          {NAV_ITEMS.map((item) => (
            <a
              key={item.to}
              href={item.to}
              style={styles.navLink}
              onClick={(event) => {
                event.preventDefault();
                window.history.pushState({}, "", item.to);
                window.dispatchEvent(new PopStateEvent("popstate", { state: {} }));
              }}
            >
              {item.label}
            </a>
          ))}
        </div>

        <div style={styles.footerRow}>
          <button
            type="button"
            style={styles.actionBtn}
            onClick={() => {
              props.onResetData();
              setResetTick((n) => n + 1);
            }}
          >
            重置内存假数据
          </button>
          <button type="button" style={styles.exitBtn} onClick={props.onExitMock}>
            退出 Mock
          </button>
        </div>

        {resetTick > 0 ? (
          <p style={styles.toast} key={resetTick}>
            已恢复初始假数据（请点页面上的「刷新」查看最新列表）
          </p>
        ) : null}
        <p style={styles.footnote}>
          数据只存在当前页面内存，不写入 SQLite；接口在 <code>window.fetch</code> 层拦截。 退出 Mock
          或带 <code>?mock=0</code> 打开即恢复真实后端。登录接口接受任意非空账号密码。
        </p>
      </section>
    </div>
  );
}
