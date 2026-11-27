import test from "node:test";
import assert from "node:assert/strict";
import { hashPassword, verifyPassword, randomToken } from "../src/auth/password.js";
import { createSessionStore, parseCookies, sessionCookie, SESSION_COOKIE } from "../src/auth/session.js";

test("scrypt password hash + verify; wrong password fails; tamper-proof", () => {
    const stored = hashPassword("correct horse battery staple");
    assert.match(stored, /^scrypt\$/);
    assert.equal(verifyPassword("correct horse battery staple", stored), true);
    assert.equal(verifyPassword("wrong", stored), false);
    assert.equal(verifyPassword("x", "not-a-valid-hash"), false);
    assert.equal(verifyPassword("x", stored + "junk"), false);
});

test("different salts -> different hashes for same password", () => {
    assert.notEqual(hashPassword("same"), hashPassword("same"));
});

test("randomToken is url-safe + unique", () => {
    const a = randomToken(16), b = randomToken(16);
    assert.notEqual(a, b);
    assert.match(a, /^[A-Za-z0-9_-]+$/);
});

test("session store: create/get/destroy + expiry", async () => {
    const s = createSessionStore();
    const sess = s.create("user1", { method: "password" }, 1000);
    assert.ok(sess.token);
    assert.equal(s.get(sess.token).userId, "user1");
    s.destroy(sess.token);
    assert.equal(s.get(sess.token), null);

    const short = s.create("u", {}, 1);
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(s.get(short.token), null);
});

test("parseCookies", () => {
    assert.deepEqual(parseCookies(`${SESSION_COOKIE}=abc; foo=bar; baz=`), { [SESSION_COOKIE]: "abc", foo: "bar", baz: "" });
    assert.deepEqual(parseCookies(""), {});
});

test("sessionCookie is HttpOnly SameSite=Lax", () => {
    const c = sessionCookie("tok", { maxAgeMs: 60000 });
    assert.match(c, new RegExp(`${SESSION_COOKIE}=tok`));
    assert.match(c, /HttpOnly/);
    assert.match(c, /SameSite=Lax/);
});
