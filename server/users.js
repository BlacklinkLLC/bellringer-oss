/**
 * Self-hosted user store (JSON file, no database).
 *
 * `data/users.json` holds users; never served over HTTP. Passwords are
 * scrypt-hashed (see src/auth/password.js). Roles are simple strings
 * ("admin", "user", …); "admin" gates the Administrator Panel.
 */

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { hashPassword, verifyPassword, randomToken } from "../src/auth/password.js";

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const DATA_DIR = process.env.BELLRINGER_DATA_DIR || path.join(ROOT, "data");
const USERS_FILE = path.join(DATA_DIR, "users.json");

async function readAll() {
    try {
        const parsed = JSON.parse(await fs.readFile(USERS_FILE, "utf8"));
        return Array.isArray(parsed) ? parsed : [];
    } catch {
        return [];
    }
}

async function writeAll(users) {
    await fs.mkdir(DATA_DIR, { recursive: true });
    await fs.writeFile(USERS_FILE, JSON.stringify(users, null, 2));
}

export function sanitizeUser(user) {
    if (!user) return null;
    const { passwordHash, ...rest } = user;
    return rest;
}

export async function listUsers() {
    return (await readAll()).map(sanitizeUser);
}

export async function countUsers() {
    return (await readAll()).length;
}

export async function findUserById(id) {
    return (await readAll()).find((u) => u.id === id) || null;
}

export async function findUserByLogin(login) {
    const key = String(login || "").toLowerCase();
    return (await readAll()).find(
        (u) => (u.username || "").toLowerCase() === key || (u.email || "").toLowerCase() === key
    ) || null;
}

export async function findUserBySamlNameId(nameId) {
    const key = String(nameId || "").toLowerCase();
    return (await readAll()).find((u) => (u.samlNameId || "").toLowerCase() === key) || null;
}

export async function createUser({
    username,
    email = "",
    password = null,
    roles = ["user"],
    samlNameId = null,
    passwordHash = null,
    mustChangePassword = false
} = {}) {
    const users = await readAll();
    const uname = String(username || email || samlNameId || "").trim();
    if (!uname) throw new Error("A username or email is required.");
    if (users.some((u) => u.username.toLowerCase() === uname.toLowerCase())) {
        throw new Error(`A user named "${uname}" already exists.`);
    }
    if (email && users.some((u) => (u.email || "").toLowerCase() === email.toLowerCase())) {
        throw new Error(`A user with email "${email}" already exists.`);
    }

    const user = {
        id: randomToken(12),
        username: uname,
        email,
        passwordHash: passwordHash || (password != null ? hashPassword(password) : null),
        roles: Array.isArray(roles) && roles.length ? roles : ["user"],
        samlNameId,
        mustChangePassword,
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString()
    };
    users.push(user);
    await writeAll(users);
    return sanitizeUser(user);
}

export async function updateUser(id, patch) {
    const users = await readAll();
    const i = users.findIndex((u) => u.id === id);
    if (i < 0) throw new Error("User not found.");
    const user = users[i];
    if (patch.roles) user.roles = patch.roles;
    if (patch.email !== undefined) user.email = patch.email;
    if (patch.username !== undefined) user.username = patch.username;
    if (patch.samlNameId !== undefined) user.samlNameId = patch.samlNameId;
    if (patch.password) user.passwordHash = hashPassword(patch.password);
    if (patch.passwordHash !== undefined) user.passwordHash = patch.passwordHash;
    if (patch.mustChangePassword !== undefined) user.mustChangePassword = patch.mustChangePassword;
    user.updatedAt = new Date().toISOString();
    users[i] = user;
    await writeAll(users);
    return sanitizeUser(user);
}

export async function deleteUser(id) {
    const users = await readAll();
    const next = users.filter((u) => u.id !== id);
    await writeAll(next);
    return next.length !== users.length;
}

export async function verifyLogin(login, password) {
    const user = await findUserByLogin(login);
    if (!user || !user.passwordHash) return null;
    return verifyPassword(password, user.passwordHash) ? user : null;
}

export function hasRole(user, role) {
    return Boolean(user && Array.isArray(user.roles) && user.roles.includes(role));
}
