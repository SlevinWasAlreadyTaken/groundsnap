/** Random credentials and hashing. Nothing here is stored in clear. */
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";

export type TokenPrefix = "gs_at" | "gs_rt" | "gs_dt" | "gs_code";

/** 256 bits of randomness, prefixed so a leaked token is easy to recognise (and to scan for). */
export function newToken(prefix: TokenPrefix): string {
  return `${prefix}_${randomBytes(32).toString("base64url")}`;
}

export const newId = (bytes = 16): string => randomBytes(bytes).toString("base64url");

export const sha256 = (value: string): string => createHash("sha256").update(value).digest("hex");

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** The owner's password, kept only as a salted scrypt hash in memory. */
export class OwnerPassword {
  private readonly salt = randomBytes(16);
  private readonly hash: Buffer;

  constructor(password: string) {
    if (password.length < 12) throw new Error("OWNER_PASSWORD must be at least 12 characters");
    this.hash = scryptSync(password, this.salt, 32);
  }

  verify(candidate: string): boolean {
    const given = scryptSync(candidate, this.salt, 32);
    return timingSafeEqual(given, this.hash);
  }
}

/**
 * Signed owner session cookies for the admin and consent pages.
 * The key is random per process: restarting the server logs the owner out, which is fine.
 */
export class SessionSigner {
  private readonly key = randomBytes(32);

  constructor(private readonly ttlMs = 12 * 60 * 60 * 1000) {}

  issue(now: Date): string {
    const payload = `owner.${now.getTime() + this.ttlMs}`;
    return `${payload}.${this.sign(payload)}`;
  }

  verify(cookie: string | undefined, now: Date): boolean {
    if (!cookie) return false;
    const i = cookie.lastIndexOf(".");
    if (i < 0) return false;
    const payload = cookie.slice(0, i);
    if (!safeEqual(cookie.slice(i + 1), this.sign(payload))) return false;
    const expires = Number(payload.split(".")[1]);
    return Number.isFinite(expires) && expires > now.getTime();
  }

  private sign(payload: string): string {
    return createHmac("sha256", this.key).update(payload).digest("base64url");
  }
}
