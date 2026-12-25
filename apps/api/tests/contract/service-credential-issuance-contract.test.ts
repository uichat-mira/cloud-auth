import { describe, expect, it } from "vitest";
import {
  CLOUD_GUANLAN_AUDIENCE,
  CLOUD_WHO_YOU_AUDIENCE,
  CLOUD_RELAY_TRANSPORT_AUDIENCE,
  GUANLAN_READ_SCOPE,
  WHOYOU_MAIL_WRITE_SCOPE,
  WHOYOU_READ_SCOPE,
  issuedServiceCredentialSchema,
  serviceCredentialAudienceSchema,
  serviceCredentialErrorEnvelopeSchema,
  serviceCredentialJwksSchema,
  serviceCredentialRequestSchema,
  serviceCredentialScopeSchema,
} from "@uichat-mira/cloud-auth-contracts";

describe("service credential HTTP contract", () => {
  it("accepts only supported explicit audiences and the Relay transport context", () => {
    expect(
      serviceCredentialRequestSchema.parse({ audience: CLOUD_GUANLAN_AUDIENCE }),
    ).toEqual({ audience: CLOUD_GUANLAN_AUDIENCE });

    expect(
      serviceCredentialRequestSchema.parse({
        audience: CLOUD_GUANLAN_AUDIENCE,
        scopes: [GUANLAN_READ_SCOPE],
      }),
    ).toEqual({ audience: CLOUD_GUANLAN_AUDIENCE, scopes: [GUANLAN_READ_SCOPE] });

    expect(
      serviceCredentialRequestSchema.parse({
        audience: CLOUD_RELAY_TRANSPORT_AUDIENCE,
        relay: { room: "room-7f3a", role: "client" },
      }),
    ).toEqual({
      audience: CLOUD_RELAY_TRANSPORT_AUDIENCE,
      relay: { room: "room-7f3a", role: "client" },
    });

    for (const body of [
      {},
      { audience: "mira:unknown" },
      { audience: "mira:service:mail" },
      { audience: "mira:cloud-shiyan" },
      { audience: CLOUD_RELAY_TRANSPORT_AUDIENCE },
      { audience: "mira:cloud-shiyan", relay: { room: "room-1", role: "client" } },
      { audience: "mira:cloud-shiyan", accountId: "account-1" },
      { audience: "mira:cloud-shiyan", deviceId: "device-1" },
      { audience: "mira:cloud-shiyan", scope: ["shiyan:authenticate"] },
      { audience: "mira:cloud-shiyan", scopes: ["shiyan:authenticate"] },
      { audience: "mira:cloud-shiyan", kid: "key-1" },
      { audience: "https://shiyan.example.com/api" },
      { audience: CLOUD_RELAY_TRANSPORT_AUDIENCE, relay: { room: "room-1", role: "owner" } },
    ]) {
      expect(serviceCredentialRequestSchema.safeParse(body).success).toBe(false);
    }

    expect(serviceCredentialAudienceSchema.safeParse("mira:cloud-shiyan").success).toBe(false);
    expect(serviceCredentialAudienceSchema.safeParse("mira:service:mail").success).toBe(false);
    expect(serviceCredentialScopeSchema.safeParse("shiyan:authenticate").success).toBe(false);
    expect(serviceCredentialScopeSchema.safeParse("service:mail").success).toBe(false);
  });

  it("keeps the issuance response free of Cloud Session material", () => {
    const response = {
      token: "header.payload.signature",
      tokenType: "Bearer",
      audience: CLOUD_GUANLAN_AUDIENCE,
      expiresAt: "2026-10-24T10:05:00.000Z",
    };
    expect(issuedServiceCredentialSchema.parse(response)).toEqual(response);

    for (const invalid of [
      { ...response, sessionToken: "mcs_v1.id.secret" },
      { ...response, tokenType: "Session" },
      { ...response, audience: "mira:unknown" },
      { ...response, audience: "mira:cloud-shiyan" },
      { ...response, expiresAt: "tomorrow" },
      { ...response, accountId: "account-1" },
    ]) {
      expect(issuedServiceCredentialSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("publishes only Ed25519 signature verification public keys", () => {
    const jwks = {
      keys: [
        {
          kty: "OKP",
          crv: "Ed25519",
          use: "sig",
          alg: "EdDSA",
          kid: "cloud-auth-2026-10",
          x: "11qYAYKxCrfVS_7TyWQHOg7hcvPapiMlrwIaaPcHURo",
        },
      ],
    };
    expect(serviceCredentialJwksSchema.parse(jwks)).toEqual(jwks);

    for (const invalid of [
      { keys: [{ ...jwks.keys[0], d: "private" }] },
      { keys: [{ ...jwks.keys[0], kty: "RSA" }] },
      { keys: [{ ...jwks.keys[0], crv: "P-256" }] },
      { keys: [{ ...jwks.keys[0], use: "enc" }] },
      { keys: [{ ...jwks.keys[0], alg: "RS256" }] },
      { keys: [{ ...jwks.keys[0], kid: "key with spaces" }] },
      { keys: [{ ...jwks.keys[0], x: "" }] },
      { keys: [], extra: true },
    ]) {
      expect(serviceCredentialJwksSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("uses a bounded public error envelope", () => {
    for (const code of [
      "SERVICE_CREDENTIAL_INVALID_REQUEST",
      "SERVICE_CREDENTIAL_REAUTH_REQUIRED",
      "SERVICE_CREDENTIAL_DEVICE_REQUIRED",
      "SERVICE_CREDENTIAL_RELAY_NOT_AUTHORIZED",
      "SERVICE_CREDENTIAL_UNAVAILABLE",
      "SERVICE_CREDENTIAL_INTERNAL_ERROR",
    ]) {
      expect(
        serviceCredentialErrorEnvelopeSchema.parse({
          error: { code, message: "message" },
        }).error.code,
      ).toBe(code);
    }
    for (const invalid of [
      { error: { code: "AUTH_INVALID_CREDENTIALS", message: "message" } },
      { error: { code: "SERVICE_CREDENTIAL_INVALID_REQUEST" } },
      { error: { code: "SERVICE_CREDENTIAL_INVALID_REQUEST", message: "" } },
      { error: { code: "SERVICE_CREDENTIAL_INVALID_REQUEST", message: "message", extra: 1 } },
    ]) {
      expect(serviceCredentialErrorEnvelopeSchema.safeParse(invalid).success).toBe(false);
    }
  });

  it("rejects all retired Who You issuance request shapes", () => {
    for (const body of [
      { audience: CLOUD_WHO_YOU_AUDIENCE },
      { audience: CLOUD_WHO_YOU_AUDIENCE, scopes: [WHOYOU_READ_SCOPE] },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scopes: [WHOYOU_READ_SCOPE, WHOYOU_MAIL_WRITE_SCOPE],
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          draft_id: "dr_0123456789abcdef",
          draft_version: 7,
          content_hash: "a".repeat(64),
          nonce: "nonce-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          action: "link",
          provider: "gmail",
          mailbox_id: null,
          nonce: "nonce-link-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          action: "unlink",
          provider: "imap_smtp",
          mailbox_id: "mailbox-0123456789abcdef",
          nonce: "nonce-unlink-0123456789abcdef",
        },
      },
    ]) {
      expect(serviceCredentialRequestSchema.safeParse(body).success).toBe(false);
    }

    for (const body of [
      { audience: CLOUD_WHO_YOU_AUDIENCE, scopes: [] },
      { audience: CLOUD_WHO_YOU_AUDIENCE, scopes: [WHOYOU_MAIL_WRITE_SCOPE] },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scopes: [WHOYOU_READ_SCOPE, WHOYOU_READ_SCOPE],
      },
      { audience: CLOUD_WHO_YOU_AUDIENCE, scopes: ["whoyou.mail.send"] },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scopes: [WHOYOU_READ_SCOPE],
        confirmation: {
          actor: "user",
          draft_id: "dr_0123456789abcdef",
          draft_version: 7,
          content_hash: "a".repeat(64),
          nonce: "nonce-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "device",
          draft_id: "dr_0123456789abcdef",
          draft_version: 7,
          content_hash: "a".repeat(64),
          nonce: "nonce-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          action: "link",
          provider: "gmail",
          mailbox_id: "must-be-null",
          nonce: "nonce-link-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          action: "unlink",
          provider: "microsoft",
          mailbox_id: null,
          nonce: "nonce-unlink-0123456789abcdef",
        },
      },
      {
        audience: CLOUD_WHO_YOU_AUDIENCE,
        confirmation: {
          actor: "user",
          action: "link",
          provider: "gmail",
          mailbox_id: null,
          nonce: "nonce-link-0123456789abcdef",
          extra: true,
        },
      },
      { audience: CLOUD_WHO_YOU_AUDIENCE, consumer_id: "account-0001" },
      { audience: CLOUD_WHO_YOU_AUDIENCE, accountId: "account-0001" },
    ]) {
      expect(serviceCredentialRequestSchema.safeParse(body).success).toBe(
        false,
      );
    }
  });
});
