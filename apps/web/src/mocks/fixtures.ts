import {
  REMOTE_DEVICE_SCOPES,
  type AccountIdentity,
  type ApplicationManifest,
  type ApplicationServiceCatalogEntry,
  type HostGrantManagementEntry,
  type MiraDevice,
  type OwnedApplicationInstance,
  type RemoteDeviceScope,
} from "@uichat-mira/cloud-auth-contracts";

type ApplicationDeclaredService = ApplicationManifest["services"][number];
import type { DcPolicy } from "@/lib/dc-control";
import type { MockScenario } from "./config";

export interface MockServiceGrant {
  appId: string;
  serviceId: string;
  resource: string;
  revision: number;
}

export interface MockSchedule {
  scheduleId: string;
  name: string;
  kind: string;
  status: "active" | "paused" | "completed";
  nextRunAt: string | null;
  timezone: string;
  deliveryTargets: { type: string; label?: string }[];
}

export interface MockRun {
  runId: string;
  status: string;
  createdAt: string;
  finishedAt: string | null;
  chat?: { channel: string } | null;
}

export interface MockDcState {
  running: boolean;
  remainingSeconds: number | null;
  policy: DcPolicy;
}

export interface MockData {
  account: AccountIdentity;
  devices: MiraDevice[];
  hosts: HostGrantManagementEntry[];
  applications: OwnedApplicationInstance[];
  serviceGrants: MockServiceGrant[];
  schedules: MockSchedule[];
  runs: MockRun[];
  dc: Record<"aliyun" | "tencent", MockDcState>;
}

const MOCK_ACCOUNT: AccountIdentity = {
  id: "mock-account-tao",
  username: "tao",
};

const MOBILE_1 = "11111111-1111-4111-8111-111111111101";
const MOBILE_2 = "22222222-2222-4222-8222-222222222202";
const MOBILE_3 = "33333333-3333-4333-8333-333333333303";
const DESKTOP_1 = "44444444-4444-4444-8444-444444444404";
const WEB_1 = "55555555-5555-4555-8555-555555555505";

function isoAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString();
}

function isoAhead(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

const SCOPE_READ: RemoteDeviceScope[] = [
  "threads:read",
  "messages:read",
  "agent:read",
  "tools:read",
];
const SCOPE_STANDARD: RemoteDeviceScope[] = [
  "threads:read",
  "messages:read",
  "messages:write",
  "agent:read",
  "agent:approve",
  "tools:read",
  "tools:invoke",
];

interface AppSpec {
  appId: string;
  projectId: string;
  origin: string;
  name: string;
  description: string;
  disabled?: boolean;
  icon?: boolean;
  services: ApplicationDeclaredService[];
}

function makeService(
  serviceId: string,
  name: string,
  origin: string,
  description: string,
  scopes: string[],
  type: "mcp" | "http-agent" = "mcp",
): ApplicationDeclaredService {
  return {
    serviceId,
    name,
    description,
    type,
    protocol: {
      name: type === "mcp" ? "mcp" : "http",
      version: "1.0.0",
      endpoint: `${origin}/protocol/${serviceId}`,
    },
    resource: `${origin}/services/${serviceId}`,
    scopes,
    targets: ["mobile", "desktop"],
    ...(type === "mcp"
      ? {
          capabilities: [
            {
              id: "read",
              title: "读取数据",
              description: "只读访问该服务中的内容",
              toolRefs: [`${serviceId}.read`],
            },
            {
              id: "write",
              title: "写入操作",
              description: "执行会产生外部副作用的操作（需确认）",
              toolRefs: [`${serviceId}.write`],
            },
          ],
        }
      : {}),
  };
}

function buildApplication(spec: AppSpec): OwnedApplicationInstance {
  const { origin } = spec;
  return {
    appId: spec.appId,
    origin,
    manifest: {
      schemaVersion: "1",
      appId: spec.appId,
      projectId: spec.projectId,
      name: spec.name,
      description: spec.description,
      homeUrl: origin,
      ...(spec.icon === false ? {} : { iconUrl: `${origin}/brand/icon.svg` }),
      manifestRevision: 3,
      oauth: {
        clientId: `oauth-${spec.projectId}`,
        redirectUris: [`${origin}/auth/callback`],
      },
      registrationVerification: {
        endpoint: `${origin}/.well-known/mira-registration-verify`,
      },
      services: spec.services,
    },
    disabledAt: spec.disabled ? isoAgo(3 * 86_400_000) : null,
    createdAt: isoAgo(30 * 86_400_000),
    updatedAt: isoAgo(2 * 3_600_000),
  };
}

function richApplications(): OwnedApplicationInstance[] {
  return [
    buildApplication({
      appId: "app-who-you-prod",
      projectId: "who-you",
      origin: "https://who-you.tomz.io",
      name: "Who You 邮箱助手",
      description: "连接个人邮箱，通过 MCP 提供邮件检索、摘要和草稿整理能力。",
      services: [
        makeService(
          "mailbox",
          "邮箱检索",
          "https://who-you.tomz.io",
          "按发件人、主题和时间范围检索邮件",
          ["mail.read", "mail.search"],
        ),
        makeService(
          "draft-composer",
          "邮件草稿助手",
          "https://who-you.tomz.io",
          "生成回复草稿并写入待发送箱（发送前需确认）",
          ["mail.draft.read", "mail.draft.write"],
        ),
      ],
    }),
    buildApplication({
      appId: "app-knowledge-space",
      projectId: "knowledge-space",
      origin: "https://knowledge.example.com",
      name: "Knowledge Space 知识库（第三方示例）",
      description: "通过开放平台 V1 接入的第三方应用示例，演示实例声明与服务授权。",
      services: [
        makeService("docs", "文档检索", "https://knowledge.example.com", "检索团队文档与知识条目", [
          "docs.read",
          "docs.write",
        ]),
      ],
    }),
    buildApplication({
      appId: "app-guanlan-agent",
      projectId: "guanlan",
      origin: "https://guanlan.tomz.io",
      name: "观澜数据洞察 Agent",
      description: "非 MCP 的云端 Agent 示例：定时行业追踪与数据简报。",
      services: [
        makeService(
          "insight-agent",
          "行业洞察",
          "https://guanlan.tomz.io",
          "订阅行业动态并生成结构化研究简报",
          ["insight.read"],
          "http-agent",
        ),
      ],
    }),
    buildApplication({
      appId: "app-legacy-notes",
      projectId: "legacy-notes",
      origin: "https://notes.example.com",
      name: "旧版笔记同步（已停用）",
      description: "演示停用状态与“当前没有声明服务”的空态卡片。",
      disabled: true,
      icon: false,
      services: [],
    }),
  ];
}

function grantsForApps(applications: OwnedApplicationInstance[]): MockServiceGrant[] {
  const grants: MockServiceGrant[] = [];
  for (const app of applications) {
    if (app.disabledAt !== null) continue;
    for (const service of app.manifest.services) {
      grants.push({
        appId: app.appId,
        serviceId: service.serviceId,
        resource: service.resource,
        revision: 1,
      });
    }
  }
  return grants;
}

function richDevices(): MiraDevice[] {
  return [
    {
      id: MOBILE_1,
      platform: "mobile",
      clientName: "Mira Mobile",
      clientVersion: "1.4.2",
      deviceName: "Tao 的 iPhone 16 Pro",
      osName: "iOS",
      osVersion: "19.1",
      createdAt: isoAgo(45 * 86_400_000),
      lastSeenAt: isoAgo(3 * 60_000),
      revokedAt: null,
    },
    {
      id: MOBILE_2,
      platform: "mobile",
      clientName: "Mira Mobile",
      clientVersion: "1.3.0",
      deviceName: "备用安卓机 · Xiaomi 15",
      osName: "Android",
      osVersion: "16",
      createdAt: isoAgo(20 * 86_400_000),
      lastSeenAt: isoAgo(2 * 3_600_000),
      revokedAt: null,
    },
    {
      id: MOBILE_3,
      platform: "mobile",
      clientName: "Mira Mobile",
      clientVersion: "1.1.0",
      deviceName: "旧 iPhone（已撤销）",
      osName: "iOS",
      osVersion: "18.4",
      createdAt: isoAgo(200 * 86_400_000),
      lastSeenAt: isoAgo(30 * 86_400_000),
      revokedAt: isoAgo(12 * 86_400_000),
    },
    {
      id: DESKTOP_1,
      platform: "desktop",
      clientName: "Mira Desktop",
      clientVersion: "0.19.3",
      deviceName: "Tao 的 MacBook Pro",
      osName: "macOS",
      osVersion: "15.7.2",
      createdAt: isoAgo(90 * 86_400_000),
      lastSeenAt: isoAgo(40_000),
      revokedAt: null,
    },
    {
      id: WEB_1,
      platform: "web",
      clientName: "Mira Portal",
      clientVersion: "1.0.0",
      deviceName: "Chrome · macOS",
      osName: "macOS",
      osVersion: "15.7",
      createdAt: isoAgo(2 * 86_400_000),
      lastSeenAt: isoAgo(10_000),
      revokedAt: null,
    },
  ];
}

function richHosts(accountId: string): HostGrantManagementEntry[] {
  return [
    {
      host: {
        id: "host-macbook-pro-01",
        displayName: "Tao 的 MacBook Pro",
        clientVersion: "0.19.3",
        availability: "available",
      },
      accountId,
      policyConfigured: true,
      policyScopes: [...SCOPE_STANDARD],
      revision: 4,
      grants: [
        { mobileDeviceId: MOBILE_1, scopes: [...SCOPE_STANDARD], status: "active" },
        { mobileDeviceId: MOBILE_2, scopes: ["threads:read", "messages:read"], status: "active" },
      ],
    },
    {
      host: {
        id: "host-mac-studio-02",
        displayName: "工作室 Mac Studio",
        clientVersion: "0.18.1",
        availability: "offline",
      },
      accountId,
      policyConfigured: false,
      policyScopes: [...SCOPE_READ],
      revision: 2,
      grants: [{ mobileDeviceId: MOBILE_1, scopes: [...SCOPE_READ], status: "active" }],
    },
    {
      host: {
        id: "host-unconfigured-03",
        displayName: "未配置策略的备用 Mac mini",
        clientVersion: "0.17.0",
        availability: "offline",
      },
      accountId,
      policyConfigured: false,
      policyScopes: [],
      revision: 1,
      grants: [],
    },
  ];
}

function stressExtras(base: MockData): void {
  const longName =
    "这是一台名字非常非常长的移动设备用来测试在窄屏和桌面端换行截断的表现 iPhone 16 Pro Max";
  const firstHost = base.hosts[0];
  if (!firstHost) return;

  for (let i = 0; i < 7; i += 1) {
    const index = i + 4;
    const id = `66666666-6666-4666-8666-6666666666${String(index).padStart(2, "0")}`;
    base.devices.push({
      id,
      platform: "mobile",
      clientName: "Mira Mobile Enterprise Edition",
      clientVersion: `2.${index}.0-beta.${index}`,
      deviceName: i === 0 ? longName : `${longName.slice(0, 18)} #${index}`,
      osName: "Android",
      osVersion: "16.0.1-security-patch-2026-12",
      createdAt: isoAgo((index + 1) * 86_400_000),
      lastSeenAt: isoAgo(index * 600_000),
      revokedAt: null,
    });
    firstHost.grants.push({
      mobileDeviceId: id,
      scopes: [...REMOTE_DEVICE_SCOPES],
      status: i % 3 === 0 ? "revoked" : "active",
    });
    firstHost.policyScopes = [...REMOTE_DEVICE_SCOPES];
  }

  for (let i = 0; i < 8; i += 1) {
    const n = i + 1;
    base.applications.push(
      buildApplication({
        appId: `app-stress-suite-${String(n).padStart(3, "0")}-with-a-very-long-identifier-suffix`,
        projectId: `stress-project-${n}`,
        origin: `https://stress-${n}.apps.example.com`,
        name:
          n === 1
            ? "超长应用名称压力测试：Mira 全场景智能协同与企业级多模态自动化工作台（企业旗舰定制版）"
            : `压力测试应用 #${n}`,
        description:
          "这是一段用于验证卡片高度、行内换行、按钮挤压与列表滚动容器边界的较长描述文本。".repeat(
            n === 1 ? 3 : 1,
          ),
        services: [
          makeService(
            `svc-${n}-a`,
            `复杂业务能力服务 ${n} 号（包含读写、审批、撤回与跨域同步）`,
            `https://stress-${n}.apps.example.com`,
            "多能力描述文本 ".repeat(12),
            Array.from({ length: 12 }, (_, k) => `scope.${n}.${k}`),
          ),
        ],
      }),
    );
  }
  base.serviceGrants = grantsForApps(base.applications);
}

function createInitialMockData(): MockData {
  const applications = richApplications();
  return {
    account: { ...MOCK_ACCOUNT },
    devices: richDevices(),
    hosts: richHosts(MOCK_ACCOUNT.id),
    applications,
    serviceGrants: grantsForApps(applications),
    schedules: [
      {
        scheduleId: "sch-morning-brief",
        name: "每日 AI 与开源早报",
        kind: "research",
        status: "active",
        nextRunAt: isoAhead(4 * 3_600_000),
        timezone: "Asia/Shanghai",
        deliveryTargets: [
          { type: "feishu", label: "飞书 · 产品研发群" },
          { type: "wecom", label: "企业微信 · 观察员" },
        ],
      },
      {
        scheduleId: "sch-weekly-competitor",
        name: "竞品动态周报与邮箱摘要整理",
        kind: "research",
        status: "paused",
        nextRunAt: null,
        timezone: "Asia/Shanghai",
        deliveryTargets: [{ type: "feishu", label: "飞书 · 个人助手" }],
      },
      {
        scheduleId: "sch-oneoff-archive",
        name: "Q4 归档一次性整理任务",
        kind: "maintenance",
        status: "completed",
        nextRunAt: null,
        timezone: "UTC",
        deliveryTargets: [],
      },
    ],
    runs: [
      {
        runId: "run-20261225-080001",
        status: "succeeded",
        createdAt: isoAgo(3 * 3_600_000),
        finishedAt: isoAgo(3 * 3_600_000 - 95_000),
        chat: { channel: "飞书 · 产品研发群" },
      },
      {
        runId: "run-20261224-080004",
        status: "succeeded",
        createdAt: isoAgo(27 * 3_600_000),
        finishedAt: isoAgo(27 * 3_600_000 - 112_000),
        chat: { channel: "定时研究" },
      },
      {
        runId: "run-20261223-080002",
        status: "failed",
        createdAt: isoAgo(51 * 3_600_000),
        finishedAt: isoAgo(51 * 3_600_000 - 30_000),
        chat: { channel: "定时研究" },
      },
      {
        runId: "run-20261222-080009",
        status: "running",
        createdAt: isoAgo(6 * 60_000),
        finishedAt: null,
        chat: { channel: "飞书 · 临时任务" },
      },
    ],
    dc: {
      aliyun: {
        running: true,
        remainingSeconds: 2345,
        policy: { durationMinutes: 60, memoryMiB: 384, cpuPercent: 50, minAvailableMiB: 512 },
      },
      tencent: {
        running: false,
        remainingSeconds: null,
        policy: { durationMinutes: 30, memoryMiB: 256, cpuPercent: 25, minAvailableMiB: 384 },
      },
    },
  };
}

export function createMockDataForScenario(scenario: MockScenario): MockData {
  const base = createInitialMockData();
  if (scenario === "empty") {
    base.devices = [];
    base.hosts = [];
    base.applications = [];
    base.serviceGrants = [];
    base.schedules = [];
    base.runs = [];
    base.dc.aliyun = { ...base.dc.aliyun, running: false, remainingSeconds: null };
  } else if (scenario === "stress") {
    stressExtras(base);
  }
  return base;
}

export function buildServiceCatalog(data: MockData): ApplicationServiceCatalogEntry[] {
  const entries: ApplicationServiceCatalogEntry[] = [];
  for (const grant of data.serviceGrants) {
    const app = data.applications.find((item) => item.appId === grant.appId);
    if (!app || app.disabledAt !== null) continue;
    const service = app.manifest.services.find((item) => item.serviceId === grant.serviceId);
    if (!service) continue;
    entries.push({
      ...service,
      ...(app.manifest.iconUrl ? { appIconUrl: app.manifest.iconUrl } : {}),
      appId: app.appId,
      projectId: app.manifest.projectId,
      appName: app.manifest.name,
      revision: grant.revision,
      manifestRevision: app.manifest.manifestRevision,
    });
  }
  return entries;
}
