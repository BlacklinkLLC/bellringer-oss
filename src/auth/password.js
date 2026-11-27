/**
 * Self-hosted password hashing — node:crypto scrypt (no external deps).
 * Stored format: `scrypt$N$r$p$<saltB64>$<hashB64>`. Constant-time verify.
 */

import crypto from "node:crypto";

const N = 16384;
const R = 8;
const P = 1;
const KEYLEN = 32;

export function hashPassword(password) {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync(String(password), salt, KEYLEN, { N, r: R, p: P });
    return `scrypt$${N}$${R}$${P}$${salt.toString("base64")}$${hash.toString("base64")}`;
}

export function verifyPassword(password, stored) {
    try {
        const parts = String(stored).split("$");
        if (parts.length !== 6 || parts[0] !== "scrypt") {
            return false;
        }
        const n = Number(parts[1]);
        const r = Number(parts[2]);
        const p = Number(parts[3]);
        const salt = Buffer.from(parts[4], "base64");
        const expected = Buffer.from(parts[5], "base64");
        const actual = crypto.scryptSync(String(password), salt, expected.length, { N: n, r, p });
        return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
    } catch {
        return false;
    }
}

/** Random URL-safe token. */
export function randomToken(bytes = 32) {
    return crypto.randomBytes(bytes).toString("base64url");
}
