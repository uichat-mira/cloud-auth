import { EventEmitter } from "node:events";
import { lookup } from "node:dns/promises";
import { request, type RequestOptions } from "node:https";
import type { IncomingMessage } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HttpsApplicationIconTransport } from "../../src/application-instances/transport.js";

vi.mock("node:dns/promises", () => ({ lookup: vi.fn() }));
vi.mock("node:https", () => ({ request: vi.fn() }));
afterEach(() => vi.resetAllMocks());

function response(statusCode: number, contentType: string, bytes: Buffer) {
  vi.mocked(lookup).mockResolvedValue([{ address: "1.1.1.1", family: 4 }] as never);
  vi.mocked(request).mockImplementation(((_options: RequestOptions, callback: (res: IncomingMessage) => void) => {
    const req = new EventEmitter() as EventEmitter & { end(): void; destroy(error: Error): void };
    req.destroy = error => { req.emit("error", error); };
    req.end = () => queueMicrotask(() => {
      const res = Object.assign(new EventEmitter(), { statusCode, headers: { "content-type": contentType, location: "https://127.0.0.1/" } });
      callback(res as unknown as IncomingMessage);
      res.emit("data", bytes);
      res.emit("end");
    });
    return req;
  }) as unknown as typeof request);
}

describe("public application icon transport", () => {
  it("pins DNS, uses TLS servername, and sends only image accept and host", async () => {
    const bytes = Buffer.from("89504e470d0a1a0a", "hex");
    response(200, "image/png", bytes);
    await expect(new HttpsApplicationIconTransport().get("https://app.example/brand.png")).resolves.toEqual({ contentType: "image/png", bytes });
    expect(request).toHaveBeenCalledTimes(1);
    expect(vi.mocked(request).mock.calls[0]?.[0]).toMatchObject({
      protocol: "https:", hostname: "1.1.1.1", servername: "app.example",
      method: "GET", path: "/brand.png", headers: { accept: "image/*", host: "app.example" },
    });
    expect((vi.mocked(request).mock.calls[0]?.[0] as RequestOptions).headers).toEqual({ accept: "image/*", host: "app.example" });
  });
  it.each([[302, "image/png"], [200, "text/html"], [404, "image/png"]])("rejects status %s or non-image type %s without following redirects", async (status, type) => {
    response(status, type, Buffer.from("not a valid response"));
    await expect(new HttpsApplicationIconTransport().get("https://app.example/brand.png")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    expect(request).toHaveBeenCalledTimes(1);
  });
  it("rejects oversized responses and private DNS targets", async () => {
    response(200, "image/png", Buffer.alloc(256 * 1024 + 1));
    await expect(new HttpsApplicationIconTransport().get("https://app.example/brand.png")).rejects.toMatchObject({ code: "INVALID_RESPONSE" });
    vi.mocked(lookup).mockResolvedValue([{ address: "127.0.0.1", family: 4 }] as never);
    await expect(new HttpsApplicationIconTransport().get("https://app.example/brand.png")).rejects.toMatchObject({ code: "UNSAFE_TARGET" });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
