import { generateKeyPairSync, sign as cryptoSign, type KeyObject } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CLOUD_GUANLAN_AUDIENCE,
  CLOUD_RELAY_TRANSPORT_AUDIENCE,
  CLOUD_WHO_YOU_AUDIENCE,
  GUANLAN_READ_SCOPE,
  GUANLAN_WRITE_SCOPE,
  RELAY_TRANSPORT_SCOPE,
  SERVICE_CREDENTIAL_ISSUER,
  WHOYOU_MAIL_SEND_SCOPE,
  WHOYOU_READ_SCOPE,
} from "@uichat-mira/cloud-auth-contracts";
import {
  ServiceCredentialVerificationError,
  issueServiceCredential,
  verifyServiceCredential,
  type ServiceCredentialVerifierConfig,
} from "../../src/service-credentials/index.js";

const FIXED_NOW = new Date("2026-10-24T10:00:00.000Z");
const FIXED_NOW_SECONDS = Math.floor(FIXED_NOW.getTime() / 1000);
const ACCOUNT_ID = "account-0001";
const DEVICE_ID = "device-0001";
const KEY_ID = "cloud-auth-2026-10";

const { privateKey, publicKey } = generateKeyPairSync("ed25519");
const otherKeys = generateKeyPairSync("ed25519");

function signRawToken(header: unknown, payload: unknown, key: KeyObject): string {
  const headerSegment = Buffer.from(JSON.stringify(header), "utf8").toString("base64url");
  const payloadSegment = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const signingInput = `${headerSegment}.${payloadSegment}`;
  const signature = cryptoSign(null, Buffer.from(signingInput, "ascii"), key);
  return `${signingInput}.${signature.toString("base64url")}`;
}

/**
 * Retired Shiyan claims fixture. The retired audience and scope literals are
 * spelled out on purpose as negative-test data: even validly signed historical
 * or forged Shiyan tokens must fail the canonical claims contract.
 */
function shiyanClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: SERVICE_CREDENTIAL_ISSUER,
    sub: ACCOUNT_ID,
    device_id: DEVICE_ID,
    aud: "mira:cloud-shiyan",
    scope: ["shiyan:authenticate"],
    iat: FIXED_NOW_SECONDS,
    nbf: FIXED_NOW_SECONDS,
    exp: FIXED_NOW_SECONDS + 300,
    ...overrides,
  };
}

function guanlanClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: SERVICE_CREDENTIAL_ISSUER,
    sub: ACCOUNT_ID,
    device_id: DEVICE_ID,
    aud: CLOUD_GUANLAN_AUDIENCE,
    scope: [GUANLAN_READ_SCOPE],
    consumer_id: ACCOUNT_ID,
    iat: FIXED_NOW_SECONDS,
    nbf: FIXED_NOW_SECONDS,
    exp: FIXED_NOW_SECONDS + 300,
    ...overrides,
  };
}

function relayClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    iss: SERVICE_CREDENTIAL_ISSUER,
    sub: ACCOUNT_ID,
    device_id: DEVICE_ID,
    aud: CLOUD_RELAY_TRANSPORT_AUDIENCE,
    scope: [RELAY_TRANSPORT_SCOPE],
    relay: { room: "room-7f3a", role: "client" },
    iat: FIXED_NOW_SECONDS,
    nbf: FIXED_NOW_SECONDS,
    exp: FIXED_NOW_SECONDS + 300,
    ...overrides,
  };
}

function header(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { alg: "EdDSA", typ: "JWT", kid: KEY_ID, ...overrides };
}

function guanlanVerifier(
  overrides: Partial<ServiceCredentialVerifierConfig> = {},
): ServiceCredentialVerifierConfig {
  return {
    issuer: SERVICE_CREDENTIAL_ISSUER,
    audience: CLOUD_GUANLAN_AUDIENCE,
    publicKeys: new Map([[KEY_ID, publicKey]]),
    now: () => FIXED_NOW,
    ...overrides,
  };
}

function relayVerifier(
  overrides: Partial<ServiceCredentialVerifierConfig> = {},
): ServiceCredentialVerifierConfig {
  return {
    issuer: SERVICE_CREDENTIAL_ISSUER,
    audience: CLOUD_RELAY_TRANSPORT_AUDIENCE,
    publicKeys: new Map([[KEY_ID, publicKey]]),
    expectedRelay: { room: "room-7f3a", role: "client" },
    now: () => FIXED_NOW,
    ...overrides,
  };
}

function issueGuanlanToken(): string {
  return issueServiceCredential(
    { privateKey, keyId: KEY_ID, now: () => FIXED_NOW },
    {
      accountId: ACCOUNT_ID,
      deviceId: DEVICE_ID,
      audience: CLOUD_GUANLAN_AUDIENCE,
      scope: [GUANLAN_READ_SCOPE],
      consumerId: ACCOUNT_ID,
    },
  );
}

function issueRelayToken(room = "room-7f3a", role: "client" | "host" = "client"): string {
  return issueServiceCredential(
    { privateKey, keyId: KEY_ID, now: () => FIXED_NOW },
    {
      accountId: ACCOUNT_ID,
      deviceId: DEVICE_ID,
      audience: CLOUD_RELAY_TRANSPORT_AUDIENCE,
      scope: [RELAY_TRANSPORT_SCOPE],
      relay: { room, role },
    },
  );
}

function expectVerificationError(
  action: () => unknown,
  code: ServiceCredentialVerificationError["code"],
): void {
  try {
    action();
  } catch (error) {
    expect(error).toBeInstanceOf(ServiceCredentialVerificationError);
    expect((error as ServiceCredentialVerificationError).code).toBe(code);
    return;
  }
  throw new Error(`Expected ServiceCredentialVerificationError ${code}`);
}

describe("service credential verification contract", () => {
  it("verifies a valid Guanlan credential and returns canonical claims", () => {
    const verified = verifyServiceCredential(issueGuanlanToken(), guanlanVerifier());

    expect(verified.keyId).toBe(KEY_ID);
    expect(verified.expiresAt.toISOString()).toBe("2026-10-24T10:05:00.000Z");
    expect(verified.claims).toEqual({
      iss: SERVICE_CREDENTIAL_ISSUER,
      sub: ACCOUNT_ID,
      device_id: DEVICE_ID,
      aud: CLOUD_GUANLAN_AUDIENCE,
      scope: [GUANLAN_READ_SCOPE],
      consumer_id: ACCOUNT_ID,
      iat: FIXED_NOW_SECONDS,
      nbf: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + 300,
    });
  });

  it("rejects historical or forged Shiyan credentials with INVALID_CLAIMS", () => {
    for (const claims of [
      shiyanClaims(),
      shiyanClaims({ scope: ["shiyan:authenticate", RELAY_TRANSPORT_SCOPE] }),
      shiyanClaims({ scope: [GUANLAN_READ_SCOPE] }),
    ]) {
      const forged = signRawToken(header(), claims, privateKey);
      expectVerificationError(
        () => verifyServiceCredential(forged, relayVerifier()),
        "INVALID_CLAIMS",
      );
      expectVerificationError(
        () => verifyServiceCredential(forged, guanlanVerifier()),
        "INVALID_CLAIMS",
      );
    }

    // A verifier still configured with the retired audience fails closed too.
    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueGuanlanToken(),
          guanlanVerifier({
            audience: "mira:cloud-shiyan" as ServiceCredentialVerifierConfig["audience"],
          }),
        ),
      "INVALID_VERIFIER_CONFIG",
    );
  });

  it("verifies a hosted Relay ticket only against the requested room and role", () => {
    const verified = verifyServiceCredential(
      issueRelayToken("room-7f3a", "host"),
      relayVerifier({ expectedRelay: { room: "room-7f3a", role: "host" } }),
    );

    expect(verified.claims).toMatchObject({
      aud: CLOUD_RELAY_TRANSPORT_AUDIENCE,
      relay: { room: "room-7f3a", role: "host" },
    });

    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueRelayToken("room-7f3a", "client"),
          relayVerifier({ expectedRelay: { room: "room-7f3a", role: "host" } }),
        ),
      "RELAY_CONTEXT_MISMATCH",
    );
    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueRelayToken("room-7f3a", "client"),
          relayVerifier({ expectedRelay: { room: "room-other", role: "client" } }),
        ),
      "RELAY_CONTEXT_MISMATCH",
    );
  });

  it("keeps Guanlan and Relay audiences non-interchangeable", () => {
    expectVerificationError(
      () => verifyServiceCredential(issueGuanlanToken(), relayVerifier()),
      "AUDIENCE_MISMATCH",
    );
    expectVerificationError(
      () => verifyServiceCredential(issueRelayToken(), guanlanVerifier()),
      "AUDIENCE_MISMATCH",
    );
  });

  it("rejects unexpected or malformed scope and Relay context", () => {
    for (const claims of [
      guanlanClaims({ scope: [RELAY_TRANSPORT_SCOPE] }),
      guanlanClaims({ scope: [GUANLAN_READ_SCOPE, RELAY_TRANSPORT_SCOPE] }),
      guanlanClaims({ scope: [GUANLAN_WRITE_SCOPE] }),
      guanlanClaims({ scope: ["shiyan:authenticate"] }),
      guanlanClaims({ scope: [] }),
      guanlanClaims({ scope: undefined }),
      guanlanClaims({ consumer_id: "account-0002" }),
      guanlanClaims({ aud: CLOUD_RELAY_TRANSPORT_AUDIENCE }),
    ]) {
      expectVerificationError(
        () => verifyServiceCredential(signRawToken(header(), claims, privateKey), guanlanVerifier()),
        "INVALID_CLAIMS",
      );
    }

    for (const claims of [
      relayClaims({ relay: undefined }),
      relayClaims({ relay: { room: "room-7f3a", role: "owner" } }),
      relayClaims({ relay: { room: "room 7f3a", role: "client" } }),
      relayClaims({ remoteToolScope: "terminal" }),
      relayClaims({ scope: [RELAY_TRANSPORT_SCOPE, "remote:terminal"] }),
      relayClaims({ scope: [GUANLAN_READ_SCOPE] }),
      relayClaims({ scope: ["shiyan:authenticate"] }),
    ]) {
      expectVerificationError(
        () => verifyServiceCredential(signRawToken(header(), claims, privateKey), relayVerifier()),
        "INVALID_CLAIMS",
      );
    }
  });

  it("rejects malformed headers and unsigned or unsupported algorithms", () => {
    const payload = guanlanClaims();
    for (const token of [
      "not-a-jwt",
      "a.b",
      "a.b.c.d",
      signRawToken(header({ alg: "none" }), payload, privateKey),
      signRawToken(header({ alg: "HS256" }), payload, privateKey),
      signRawToken(header({ typ: "JWS" }), payload, privateKey),
      signRawToken(header({ kid: "" }), payload, privateKey),
      signRawToken({ alg: "EdDSA", typ: "JWT" }, payload, privateKey),
    ]) {
      expectVerificationError(
        () => verifyServiceCredential(token, guanlanVerifier()),
        token === "not-a-jwt" || token === "a.b" || token === "a.b.c.d"
          ? "MALFORMED_TOKEN"
          : "INVALID_HEADER",
      );
    }
  });

  it("rejects unknown keys and invalid signatures without trusting token metadata", () => {
    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(header({ kid: "untrusted-key" }), guanlanClaims(), privateKey),
          guanlanVerifier(),
        ),
      "UNKNOWN_KEY",
    );

    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(header(), guanlanClaims(), otherKeys.privateKey),
          guanlanVerifier(),
        ),
      "INVALID_SIGNATURE",
    );

    const valid = issueGuanlanToken();
    const [headerSegment, , signatureSegment] = valid.split(".");
    const modifiedPayload = Buffer.from(
      JSON.stringify(guanlanClaims({ sub: "another-account" })),
      "utf8",
    ).toString("base64url");
    expectVerificationError(
      () =>
        verifyServiceCredential(
          `${headerSegment}.${modifiedPayload}.${signatureSegment}`,
          guanlanVerifier(),
        ),
      "INVALID_SIGNATURE",
    );
  });

  it("selects only the trusted key matching the token key id", () => {
    const trustedKeys = new Map([
      [KEY_ID, publicKey],
      ["retiring-key", otherKeys.publicKey],
    ]);

    expect(
      verifyServiceCredential(issueGuanlanToken(), guanlanVerifier({ publicKeys: trustedKeys })).keyId,
    ).toBe(KEY_ID);

    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(header({ kid: "retiring-key" }), guanlanClaims(), privateKey),
          guanlanVerifier({ publicKeys: trustedKeys }),
        ),
      "INVALID_SIGNATURE",
    );
  });

  it("rejects untrusted issuers and invalid subject or device claims", () => {
    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(header(), guanlanClaims({ iss: "mira:other-issuer" }), privateKey),
          guanlanVerifier(),
        ),
      "ISSUER_MISMATCH",
    );

    for (const claims of [
      guanlanClaims({ sub: "" }),
      guanlanClaims({ sub: undefined }),
      guanlanClaims({ device_id: "" }),
      guanlanClaims({ device_id: undefined }),
      guanlanClaims({ iat: undefined }),
      guanlanClaims({ nbf: FIXED_NOW_SECONDS + 1, exp: FIXED_NOW_SECONDS }),
    ]) {
      expectVerificationError(
        () => verifyServiceCredential(signRawToken(header(), claims, privateKey), guanlanVerifier()),
        "INVALID_CLAIMS",
      );
    }
  });

  it("fails closed on expiry, early use, future issuance and excessive lifetime", () => {
    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueGuanlanToken(),
          guanlanVerifier({ now: () => new Date((FIXED_NOW_SECONDS + 301) * 1000) }),
        ),
      "EXPIRED",
    );

    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(
            header(),
            guanlanClaims({
              nbf: FIXED_NOW_SECONDS + 30,
              exp: FIXED_NOW_SECONDS + 330,
            }),
            privateKey,
          ),
          guanlanVerifier(),
        ),
      "NOT_YET_VALID",
    );

    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(
            header(),
            guanlanClaims({
              iat: FIXED_NOW_SECONDS + 30,
              nbf: FIXED_NOW_SECONDS + 30,
              exp: FIXED_NOW_SECONDS + 330,
            }),
            privateKey,
          ),
          guanlanVerifier(),
        ),
      "IAT_IN_FUTURE",
    );

    const longLived = issueServiceCredential(
      { privateKey, keyId: KEY_ID, now: () => FIXED_NOW, ttlSeconds: 600 },
      {
        accountId: ACCOUNT_ID,
        deviceId: DEVICE_ID,
        audience: CLOUD_GUANLAN_AUDIENCE,
        scope: [GUANLAN_READ_SCOPE],
        consumerId: ACCOUNT_ID,
      },
    );
    expectVerificationError(
      () => verifyServiceCredential(longLived, guanlanVerifier({ maxTtlSeconds: 300 })),
      "TTL_EXCEEDED",
    );
  });

  it("allows bounded clock skew but still rejects claims outside it", () => {
    const expired = verifyServiceCredential(
      issueGuanlanToken(),
      guanlanVerifier({
        now: () => new Date((FIXED_NOW_SECONDS + 301) * 1000),
        clockSkewSeconds: 5,
      }),
    );
    expect(expired.claims.sub).toBe(ACCOUNT_ID);

    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueGuanlanToken(),
          guanlanVerifier({
            now: () => new Date((FIXED_NOW_SECONDS + 306) * 1000),
            clockSkewSeconds: 5,
          }),
        ),
      "EXPIRED",
    );
  });

  it("rejects unsafe verifier configurations explicitly", () => {
    const token = issueGuanlanToken();

    expectVerificationError(
      () => verifyServiceCredential(token, guanlanVerifier({ publicKeys: new Map() })),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () => verifyServiceCredential(token, guanlanVerifier({ issuer: "" })),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () =>
        verifyServiceCredential(
          token,
          guanlanVerifier({
            audience: "mira:unknown" as ServiceCredentialVerifierConfig["audience"],
          }),
        ),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () => verifyServiceCredential(token, guanlanVerifier({ maxTtlSeconds: 601 })),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () => verifyServiceCredential(token, guanlanVerifier({ clockSkewSeconds: 61 })),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () =>
        verifyServiceCredential(
          token,
          guanlanVerifier({ expectedRelay: { room: "room-1", role: "client" } }),
        ),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () =>
        verifyServiceCredential(
          issueRelayToken(),
          relayVerifier({ expectedRelay: { room: "room-1", role: "owner" as "client" } }),
        ),
      "INVALID_VERIFIER_CONFIG",
    );

    // A Relay ticket must never be accepted as connection eligibility
    // without verifying the actual requested room and peer role.
    const relayWithoutConnectionContext = relayVerifier();
    delete relayWithoutConnectionContext.expectedRelay;
    expectVerificationError(
      () => verifyServiceCredential(issueRelayToken(), relayWithoutConnectionContext),
      "INVALID_VERIFIER_CONFIG",
    );

    // An invalid injected clock must not turn every expiry comparison into false.
    expectVerificationError(
      () => verifyServiceCredential(issueGuanlanToken(), guanlanVerifier({ now: () => new Date(NaN) })),
      "INVALID_VERIFIER_CONFIG",
    );
    expectVerificationError(
      () => verifyServiceCredential(issueRelayToken(), relayVerifier({ now: () => new Date(NaN) })),
      "INVALID_VERIFIER_CONFIG",
    );
  });
});

describe("Who You credential verification contract", () => {
  const confirmation = {
    actor: "user" as const,
    draft_id: "dr_0123456789abcdef",
    draft_version: 7,
    content_hash: "a".repeat(64),
    nonce: "nonce-0123456789abcdef",
  };

  function whoYouClaims(overrides: Record<string, unknown> = {}): Record<string, unknown> {
    return {
      iss: SERVICE_CREDENTIAL_ISSUER,
      sub: ACCOUNT_ID,
      device_id: DEVICE_ID,
      aud: CLOUD_WHO_YOU_AUDIENCE,
      scope: [WHOYOU_READ_SCOPE],
      consumer_id: ACCOUNT_ID,
      iat: FIXED_NOW_SECONDS,
      nbf: FIXED_NOW_SECONDS,
      exp: FIXED_NOW_SECONDS + 300,
      ...overrides,
    };
  }

  function whoYouVerifier(): ServiceCredentialVerifierConfig {
    return {
      issuer: SERVICE_CREDENTIAL_ISSUER,
      audience: CLOUD_WHO_YOU_AUDIENCE,
      publicKeys: new Map([[KEY_ID, publicKey]]),
      now: () => FIXED_NOW,
    };
  }

  it("verifies a read credential and returns the Who You consumer", () => {
    const token = issueServiceCredential(
      { privateKey, keyId: KEY_ID, now: () => FIXED_NOW },
      {
        accountId: ACCOUNT_ID,
        deviceId: DEVICE_ID,
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scope: [WHOYOU_READ_SCOPE],
        consumerId: ACCOUNT_ID,
      },
    );

    const verified = verifyServiceCredential(token, whoYouVerifier());
    expect(verified.claims).toMatchObject({
      aud: CLOUD_WHO_YOU_AUDIENCE,
      consumer_id: ACCOUNT_ID,
      scope: [WHOYOU_READ_SCOPE],
    });
    expect("confirmation" in verified.claims).toBe(false);
  });

  it("verifies a send credential bound to one draft revision", () => {
    const token = issueServiceCredential(
      { privateKey, keyId: KEY_ID, now: () => FIXED_NOW },
      {
        accountId: ACCOUNT_ID,
        deviceId: DEVICE_ID,
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scope: [WHOYOU_MAIL_SEND_SCOPE],
        consumerId: ACCOUNT_ID,
        confirmation,
      },
    );

    const verified = verifyServiceCredential(token, whoYouVerifier());
    expect(verified.claims).toMatchObject({
      scope: [WHOYOU_MAIL_SEND_SCOPE],
      confirmation,
    });
  });

  it("keeps Who You audience non-interchangeable with Guanlan and Relay", () => {
    const token = issueServiceCredential(
      { privateKey, keyId: KEY_ID, now: () => FIXED_NOW },
      {
        accountId: ACCOUNT_ID,
        deviceId: DEVICE_ID,
        audience: CLOUD_WHO_YOU_AUDIENCE,
        scope: [WHOYOU_READ_SCOPE],
        consumerId: ACCOUNT_ID,
      },
    );

    expectVerificationError(
      () => verifyServiceCredential(token, guanlanVerifier()),
      "AUDIENCE_MISMATCH",
    );
    expectVerificationError(
      () => verifyServiceCredential(token, relayVerifier()),
      "AUDIENCE_MISMATCH",
    );
    expectVerificationError(
      () => verifyServiceCredential(issueGuanlanToken(), whoYouVerifier()),
      "AUDIENCE_MISMATCH",
    );
    expectVerificationError(
      () => verifyServiceCredential(issueRelayToken(), whoYouVerifier()),
      "AUDIENCE_MISMATCH",
    );
    expectVerificationError(
      () =>
        verifyServiceCredential(
          signRawToken(header(), shiyanClaims(), privateKey),
          whoYouVerifier(),
        ),
      "INVALID_CLAIMS",
    );
  });

  it("rejects broken draft binding and consumer claims", () => {
    for (const claims of [
      whoYouClaims({ consumer_id: "account-0002" }),
      whoYouClaims({ consumer_id: undefined }),
      whoYouClaims({ scope: [WHOYOU_MAIL_SEND_SCOPE] }),
      whoYouClaims({
        confirmation: { ...confirmation, draft_version: 0 },
      }),
      whoYouClaims({
        confirmation: { ...confirmation, content_hash: "A".repeat(64) },
      }),
      whoYouClaims({
        confirmation: { ...confirmation, nonce: "short" },
      }),
    ]) {
      expectVerificationError(
        () => verifyServiceCredential(signRawToken(header(), claims, privateKey), whoYouVerifier()),
        "INVALID_CLAIMS",
      );
    }
  });
});
