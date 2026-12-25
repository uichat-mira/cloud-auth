import { describe, expect, it } from "vitest";
import {
  CLOUD_GUANLAN_AUDIENCE,
  CLOUD_RELAY_TRANSPORT_AUDIENCE,
  CLOUD_WHO_YOU_AUDIENCE,
  GUANLAN_READ_SCOPE,
  RELAY_TRANSPORT_SCOPE,
  SERVICE_CREDENTIAL_ISSUER,
  WHOYOU_MAIL_SEND_SCOPE,
  WHOYOU_MAIL_WRITE_SCOPE,
  WHOYOU_READ_SCOPE,
  relayServiceCredentialClaimsSchema,
  relayTicketContextSchema,
  serviceCredentialAudienceSchema,
  serviceCredentialClaimsSchema,
  serviceCredentialJwtHeaderSchema,
  serviceCredentialRequestSchema,
  serviceCredentialScopeSchema,
  whoYouConfirmationSchema,
  whoYouServiceCredentialClaimsSchema,
  whoYouUserConfirmationSchema,
} from "@uichat-mira/cloud-auth-contracts";

const temporal = { iat: 1_790_000_000, nbf: 1_790_000_000, exp: 1_790_000_300 };

// Legacy literal-only fixture: proves the retired named audience stays rejected.
const retiredShiyanClaims = {
  iss: SERVICE_CREDENTIAL_ISSUER,
  sub: "account-0001",
  device_id: "device-0001",
  aud: "mira:cloud-shiyan",
  scope: ["shiyan:authenticate"],
  ...temporal,
};

const relayClaims = {
  iss: SERVICE_CREDENTIAL_ISSUER,
  sub: "account-0001",
  device_id: "device-0001",
  aud: CLOUD_RELAY_TRANSPORT_AUDIENCE,
  scope: [RELAY_TRANSPORT_SCOPE],
  relay: { room: "room-7f3a", role: "client" },
  ...temporal,
};

const guanlanClaims = {
  iss: SERVICE_CREDENTIAL_ISSUER,
  sub: "account-0001",
  device_id: "device-0001",
  aud: CLOUD_GUANLAN_AUDIENCE,
  scope: [GUANLAN_READ_SCOPE],
  consumer_id: "account-0001",
  ...temporal,
};

describe("service credential shared contract", () => {
  it("pins the stable audience, issuer and scope literals", () => {
    expect(SERVICE_CREDENTIAL_ISSUER).toBe("mira:cloud-auth");
    expect(CLOUD_RELAY_TRANSPORT_AUDIENCE).toBe("mira:cloud-relay-transport");
    expect(CLOUD_GUANLAN_AUDIENCE).toBe("mira:cloud-guanlan");
    expect(RELAY_TRANSPORT_SCOPE).toBe("relay:transport");
    expect(GUANLAN_READ_SCOPE).toBe("guanlan.read");
  });

  it("accepts only the canonical claims shape per audience", () => {
    expect(serviceCredentialClaimsSchema.parse(relayClaims)).toEqual(relayClaims);
    expect(serviceCredentialClaimsSchema.parse(guanlanClaims)).toEqual(guanlanClaims);
    expect(relayServiceCredentialClaimsSchema.parse(relayClaims)).toEqual(relayClaims);
  });

  it("rejects the retired Shiyan named audience and scope contract", () => {
    expect(serviceCredentialAudienceSchema.safeParse("mira:cloud-shiyan").success).toBe(false);
    expect(serviceCredentialScopeSchema.safeParse("shiyan:authenticate").success).toBe(false);
    expect(serviceCredentialRequestSchema.safeParse({ audience: "mira:cloud-shiyan" }).success).toBe(
      false,
    );
    expect(
      serviceCredentialRequestSchema.safeParse({
        audience: "mira:cloud-shiyan",
        scope: ["shiyan:authenticate"],
      }).success,
    ).toBe(false);
    expect(serviceCredentialClaimsSchema.safeParse(retiredShiyanClaims).success).toBe(false);
    expect(relayServiceCredentialClaimsSchema.safeParse(retiredShiyanClaims).success).toBe(false);
    expect(whoYouServiceCredentialClaimsSchema.safeParse(retiredShiyanClaims).success).toBe(false);
  });

  it("rejects cross-audience scope and context combinations", () => {
    for (const payload of [
      { ...guanlanClaims, scope: [RELAY_TRANSPORT_SCOPE] },
      { ...guanlanClaims, scope: [] },
      { ...guanlanClaims, scope: [GUANLAN_READ_SCOPE, RELAY_TRANSPORT_SCOPE] },
      { ...guanlanClaims, relay: { room: "room-7f3a", role: "client" } },
      { ...relayClaims, relay: undefined },
      { ...relayClaims, scope: [GUANLAN_READ_SCOPE] },
      { ...relayClaims, scope: ["shiyan:authenticate"] },
      { ...relayClaims, relay: { room: "room-7f3a", role: "owner" } },
      { ...relayClaims, relay: { room: "room 7f3a", role: "client" } },
      { ...relayClaims, remote: { terminal: true } },
      { ...relayClaims, scope: [RELAY_TRANSPORT_SCOPE, "remote:terminal"] },
    ]) {
      expect(serviceCredentialClaimsSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("rejects missing identity and invalid temporal claims", () => {
    for (const base of [relayClaims, guanlanClaims]) {
      for (const payload of [
        { ...base, iss: "" },
        { ...base, sub: "" },
        { ...base, device_id: "" },
        { ...base, iat: undefined },
        { ...base, nbf: undefined },
        { ...base, exp: undefined },
        { ...base, iat: 1.5 },
        { ...base, exp: temporal.iat },
        { ...base, nbf: temporal.iat - 1 },
      ]) {
        expect(serviceCredentialClaimsSchema.safeParse(payload).success).toBe(false);
      }
    }
  });

  it("accepts only EdDSA/JWT headers with a bounded kid", () => {
    expect(
      serviceCredentialJwtHeaderSchema.parse({
        alg: "EdDSA",
        typ: "JWT",
        kid: "cloud-auth-2026-10",
      }),
    ).toEqual({ alg: "EdDSA", typ: "JWT", kid: "cloud-auth-2026-10" });

    for (const header of [
      { alg: "none", typ: "JWT", kid: "key-1" },
      { alg: "HS256", typ: "JWT", kid: "key-1" },
      { alg: "EdDSA", typ: "JWS", kid: "key-1" },
      { alg: "EdDSA", typ: "JWT" },
      { alg: "EdDSA", typ: "JWT", kid: "" },
      { alg: "EdDSA", typ: "JWT", kid: "key with spaces" },
      { alg: "EdDSA", typ: "JWT", kid: "k".repeat(65) },
      { alg: "EdDSA", typ: "JWT", kid: "key-1", extra: true },
    ]) {
      expect(serviceCredentialJwtHeaderSchema.safeParse(header).success).toBe(false);
    }
  });

  it("validates Relay context as transport identity only", () => {
    expect(relayTicketContextSchema.parse({ room: "room-7f3a", role: "host" })).toEqual({
      room: "room-7f3a",
      role: "host",
    });

    for (const context of [
      { room: "room-7f3a", role: "owner" },
      { room: "", role: "client" },
      { room: "room with spaces", role: "client" },
      { room: "r".repeat(129), role: "client" },
      { room: "room-7f3a", role: "client", tool: "terminal" },
    ]) {
      expect(relayTicketContextSchema.safeParse(context).success).toBe(false);
    }
  });
});

const whoYouReadClaims = {
  iss: SERVICE_CREDENTIAL_ISSUER,
  sub: "account-0001",
  device_id: "device-0001",
  aud: CLOUD_WHO_YOU_AUDIENCE,
  scope: [WHOYOU_READ_SCOPE],
  consumer_id: "account-0001",
  ...temporal,
};

const whoYouWriteClaims = {
  ...whoYouReadClaims,
  scope: [WHOYOU_READ_SCOPE, WHOYOU_MAIL_WRITE_SCOPE],
};

const whoYouSendClaims = {
  ...whoYouReadClaims,
  scope: [WHOYOU_MAIL_SEND_SCOPE],
  confirmation: {
    actor: "user",
    draft_id: "dr_0123456789abcdef",
    draft_version: 7,
    content_hash: "a".repeat(64),
    nonce: "nonce-0123456789abcdef",
  },
};

const whoYouLinkClaims = {
  ...whoYouReadClaims,
  scope: [WHOYOU_MAIL_WRITE_SCOPE],
  confirmation: {
    actor: "user",
    action: "link",
    provider: "gmail",
    mailbox_id: null,
    nonce: "nonce-link-0123456789abcdef",
  },
};

const whoYouUnlinkClaims = {
  ...whoYouReadClaims,
  scope: [WHOYOU_MAIL_WRITE_SCOPE],
  confirmation: {
    actor: "user",
    action: "unlink",
    provider: "microsoft",
    mailbox_id: "mailbox-0123456789abcdef",
    nonce: "nonce-unlink-0123456789abcdef",
  },
};

describe("Who You service credential contract", () => {
  it("pins Who You audience and scope literals", () => {
    expect(CLOUD_WHO_YOU_AUDIENCE).toBe("mira:who-you");
    expect(WHOYOU_READ_SCOPE).toBe("whoyou.read");
    expect(WHOYOU_MAIL_WRITE_SCOPE).toBe("whoyou.mail.write");
    expect(WHOYOU_MAIL_SEND_SCOPE).toBe("whoyou.mail.send");
  });

  it("keeps the original draft confirmation schema backward-compatible", () => {
    expect(whoYouConfirmationSchema.parse(whoYouSendClaims.confirmation)).toEqual(
      whoYouSendClaims.confirmation,
    );
    expect(whoYouConfirmationSchema.safeParse(whoYouLinkClaims.confirmation).success).toBe(
      false,
    );
    expect(whoYouUserConfirmationSchema.parse(whoYouSendClaims.confirmation)).toEqual(
      whoYouSendClaims.confirmation,
    );
    expect(whoYouUserConfirmationSchema.parse(whoYouLinkClaims.confirmation)).toEqual(
      whoYouLinkClaims.confirmation,
    );
  });

  it("accepts the canonical read, write and send shapes", () => {
    for (const claims of [
      whoYouReadClaims,
      whoYouWriteClaims,
      whoYouSendClaims,
      whoYouLinkClaims,
      whoYouUnlinkClaims,
    ]) {
      expect(serviceCredentialClaimsSchema.parse(claims)).toEqual(claims);
      expect(whoYouServiceCredentialClaimsSchema.parse(claims)).toEqual(claims);
    }
  });

  it("rejects scope sets that are not canonical", () => {
    for (const payload of [
      { ...whoYouReadClaims, scope: [] },
      { ...whoYouReadClaims, scope: [WHOYOU_MAIL_WRITE_SCOPE, WHOYOU_READ_SCOPE] },
      { ...whoYouReadClaims, scope: [WHOYOU_READ_SCOPE, WHOYOU_MAIL_WRITE_SCOPE, WHOYOU_MAIL_SEND_SCOPE] },
      { ...whoYouReadClaims, scope: [WHOYOU_MAIL_SEND_SCOPE, WHOYOU_READ_SCOPE] },
      { ...whoYouWriteClaims, scope: [WHOYOU_MAIL_WRITE_SCOPE] },
    ]) {
      expect(whoYouServiceCredentialClaimsSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("requires a confirmation for send and forbids it elsewhere", () => {
    const { confirmation: confirmationValue } = whoYouSendClaims;
    for (const payload of [
      { ...whoYouSendClaims, confirmation: undefined },
      { ...whoYouReadClaims, confirmation: confirmationValue },
      { ...whoYouWriteClaims, confirmation: confirmationValue },
    ]) {
      expect(whoYouServiceCredentialClaimsSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("binds identity confirmations to write-only scope and exact operation shape", () => {
    for (const payload of [
      {
        ...whoYouLinkClaims,
        scope: [WHOYOU_READ_SCOPE, WHOYOU_MAIL_WRITE_SCOPE],
      },
      { ...whoYouLinkClaims, scope: [WHOYOU_MAIL_SEND_SCOPE] },
      { ...whoYouLinkClaims, confirmation: undefined },
      {
        ...whoYouLinkClaims,
        confirmation: {
          ...whoYouLinkClaims.confirmation,
          mailbox_id: "mailbox-1",
        },
      },
      {
        ...whoYouLinkClaims,
        confirmation: { ...whoYouLinkClaims.confirmation, provider: null },
      },
      {
        ...whoYouLinkClaims,
        confirmation: { ...whoYouLinkClaims.confirmation, provider: "unknown" },
      },
      {
        ...whoYouLinkClaims,
        confirmation: { ...whoYouLinkClaims.confirmation, nonce: "short" },
      },
      {
        ...whoYouLinkClaims,
        confirmation: { ...whoYouLinkClaims.confirmation, extra: true },
      },
      {
        ...whoYouUnlinkClaims,
        confirmation: { ...whoYouUnlinkClaims.confirmation, mailbox_id: null },
      },
      {
        ...whoYouUnlinkClaims,
        confirmation: {
          ...whoYouUnlinkClaims.confirmation,
          mailbox_id: "bad id",
        },
      },
      {
        ...whoYouUnlinkClaims,
        confirmation: { ...whoYouUnlinkClaims.confirmation, action: "link" },
      },
    ]) {
      expect(
        whoYouServiceCredentialClaimsSchema.safeParse(payload).success,
      ).toBe(false);
    }
  });

  it("rejects malformed draft binding and nonce values", () => {
    const confirmation = whoYouSendClaims.confirmation;
    for (const payload of [
      { ...whoYouSendClaims, consumer_id: "account-0002" },
      { ...whoYouSendClaims, confirmation: { ...confirmation, actor: "device" } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, draft_id: "draft with spaces" } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, draft_id: "d".repeat(129) } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, draft_version: 0 } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, draft_version: 1.5 } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, content_hash: "A".repeat(64) } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, content_hash: "a".repeat(63) } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, nonce: "short" } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, nonce: "nonce with spaces" } },
      { ...whoYouSendClaims, confirmation: { ...confirmation, extra: true } },
    ]) {
      expect(whoYouServiceCredentialClaimsSchema.safeParse(payload).success).toBe(false);
    }
  });

  it("keeps Who You credentials non-interchangeable with other audiences", () => {
    for (const aud of [CLOUD_RELAY_TRANSPORT_AUDIENCE, CLOUD_GUANLAN_AUDIENCE, "mira:cloud-shiyan"]) {
      expect(
        whoYouServiceCredentialClaimsSchema.safeParse({
          ...whoYouReadClaims,
          aud,
        }).success,
      ).toBe(false);
    }
    expect(
      serviceCredentialClaimsSchema.safeParse({
        ...whoYouReadClaims,
        aud: CLOUD_RELAY_TRANSPORT_AUDIENCE,
      }).success,
    ).toBe(false);
    expect(
      serviceCredentialClaimsSchema.safeParse({
        ...retiredShiyanClaims,
        consumer_id: "account-0001",
      }).success,
    ).toBe(false);
  });
});
