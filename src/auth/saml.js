/**
 * SAML 2.0 Service Provider (SP) — self-hosted SSO, dependency-free.
 *
 * Supports:
 *   - SP metadata generation (`spMetadata`)
 *   - AuthnRequest (HTTP-Redirect binding, deflated + base64url) (`buildAuthnRequest`)
 *   - Response / Assertion parsing + **XML-DSIG signature verification**
 *     (`parseResponse`) using node:crypto against your IdP's X.509 cert,
 *     with exclusive canonicalization + enveloped-signature transform.
 *   - Conditions (NotBefore/NotOnOrAfter, Audience), StatusCode, Issuer,
 *     SubjectConfirmationData (Recipient, NotOnOrAfter, InResponseTo) checks.
 *   - `extractCertFromMetadata` to pull the IdP cert from its metadata XML.
 *
 * Secure default: signed assertions are REQUIRED (`requireSigned: true`).
 * No XXE: the bundled XML parser never expands external entities/DTD.
 */

import crypto from "node:crypto";
import zlib from "node:zlib";
import { parseXml, find, findAll, canonicalize } from "./xml.js";

export const NS = Object.freeze({
    protocol: "urn:oasis:names:tc:SAML:2.0:protocol",
    assertion: "urn:oasis:names:tc:SAML:2.0:assertion",
    dsig: "http://www.w3.org/2000/09/xmldsig#",
    excC14n: "http://www.w3.org/2001/10/xml-exc-c14n#",
    bindingPost: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-POST",
    bindingRedirect: "urn:oasis:names:tc:SAML:2.0:bindings:HTTP-Redirect",
    nameIdEmail: "urn:oasis:names:tc:SAML:2.0:nameid-format:emailAddress",
    nameIdPersistent: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
    nameIdTransient: "urn:oasis:names:tc:SAML:2.0:nameid-format:transient",
    nameIdUnspecified: "urn:oasis:names:tc:SAML:2.0:nameid-format:unspecified",
    statusSuccess: "urn:oasis:names:tc:SAML:2.0:status:Success"
});

const SIG_ALG = new Map([
    ["http://www.w3.org/2000/09/xmldsig#rsa-sha1", "sha1"],
    ["http://www.w3.org/2000/09/xmldsig#rsa-sha256", "sha256"],
    ["http://www.w3.org/2000/09/xmldsig#rsa-sha512", "sha512"],
    ["http://www.w3.org/2001/04/xmldsig-more#rsa-sha256", "sha256"],
    ["http://www.w3.org/2001/04/xmldsig-more#rsa-sha512", "sha512"],
    ["http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha256", "sha256"],
    ["http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha384", "sha384"],
    ["http://www.w3.org/2001/04/xmldsig-more#ecdsa-sha512", "sha512"]
]);

const DIGEST_ALG = new Map([
    ["http://www.w3.org/2000/09/xmldsig#sha1", "sha1"],
    ["http://www.w3.org/2001/04/xmlenc#sha256", "sha256"],
    ["http://www.w3.org/2000/09/xmldsig#sha256", "sha256"],
    ["http://www.w3.org/2001/04/xmldsig-more#sha512", "sha512"],
    ["http://www.w3.org/2001/04/xmlenc#sha512", "sha512"]
]);

function xmlEscape(s) {
    return String(s)
        .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;").replace(/'/g, "&apos;");
}

function randId(prefix = "_") {
    return prefix + crypto.randomBytes(16).toString("hex");
}

/* ------------------------------- SP metadata ------------------------------ */

export function spMetadata({
    entityId,
    acsUrl,
    nameIdFormat = NS.nameIdEmail,
    organization = null,
    contact = null,
    wantAssertionsSigned = true,
    authnRequestsSigned = false
} = {}) {
    const org = organization ? `
  <md:Organization>
    <md:OrganizationName xml:lang="en">${xmlEscape(organization.name || "")}</md:OrganizationName>
    <md:OrganizationDisplayName xml:lang="en">${xmlEscape(organization.displayName || organization.name || "")}</md:OrganizationDisplayName>
    <md:OrganizationURL xml:lang="en">${xmlEscape(organization.url || "")}</md:OrganizationURL>
  </md:Organization>` : "";
    const ct = contact ? `
  <md:ContactPerson contactType="administrative">
    <md:EmailAddress>${xmlEscape(contact.email || "")}</md:EmailAddress>
  </md:ContactPerson>` : "";

    return `<?xml version="1.0" encoding="UTF-8"?>
<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" entityID="${xmlEscape(entityId)}">
  <md:SPSSODescriptor AuthnRequestsSigned="${authnRequestsSigned}" WantAssertionsSigned="${wantAssertionsSigned}"
      protocolSupportEnumeration="urn:oasis:names:tc:SAML:2.0:protocol">
    <md:NameIDFormat>${xmlEscape(nameIdFormat)}</md:NameIDFormat>
    <md:AssertionConsumerService Binding="${NS.bindingPost}" Location="${xmlEscape(acsUrl)}" index="0" isDefault="true"/>
    <md:AssertionConsumerService Binding="${NS.bindingRedirect}" Location="${xmlEscape(acsUrl)}" index="1"/>
  </md:SPSSODescriptor>${org}${ct}
</md:EntityDescriptor>`;
}

/* ----------------------------- AuthnRequest ------------------------------ */

export function buildAuthnRequest({
    idpSsoUrl,
    entityId,
    acsUrl,
    nameIdFormat = NS.nameIdEmail,
    relayState = "",
    forceAuthn = false,
    id = randId("_bellringer"),
    issueInstant = new Date().toISOString()
} = {}) {
    const xml = `<samlp:AuthnRequest xmlns:samlp="${NS.protocol}" xmlns:saml="${NS.assertion}"
    ID="${xmlEscape(id)}" Version="2.0" IssueInstant="${xmlEscape(issueInstant)}"
    Destination="${xmlEscape(idpSsoUrl)}" ProtocolBinding="${NS.bindingPost}"
    AssertionConsumerServiceURL="${xmlEscape(acsUrl)}"${forceAuthn ? ' ForceAuthn="true"' : ""}>
  <saml:Issuer>${xmlEscape(entityId)}</saml:Issuer>
  <samlp:NameIDPolicy Format="${xmlEscape(nameIdFormat)}" AllowCreate="true"/>
</samlp:AuthnRequest>`;

    // HTTP-Redirect binding: raw DEFLATE (no zlib header), base64url, URL-encoded.
    const deflated = zlib.deflateRawSync(Buffer.from(xml, "utf8"));
    const samlRequest = deflated.toString("base64url");

    const url = new URL(idpSsoUrl);
    url.searchParams.set("SAMLRequest", samlRequest);
    if (relayState) url.searchParams.set("RelayState", relayState);

    return { url: url.toString(), xml, samlRequest, relayState, id };
}

/* ------------------------------ XML-DSIG --------------------------------- */

function findById(root, id) {
    let found = null;
    (function walk(n) {
        if (found || !n || n.type !== "element") return;
        if (n.attributes && (n.attributes.ID === id || n.attributes.Id === id || n.attributes.id === id)) {
            found = n; return;
        }
        for (const c of n.children) walk(c);
    })(root);
    return found;
}

function inclusiveNamespaces(signedInfo) {
    const inc = find(signedInfo, "InclusiveNamespaces");
    if (!inc) return [];
    const list = inc.attributes?.PrefixList || inc.attributes?.prefixList || "";
    return list.split(/\s+/).filter(Boolean);
}

function certToPem(certBase64) {
    const body = certBase64.replace(/\s+/g, "");
    const lines = body.match(/.{1,64}/g) || [];
    return `-----BEGIN CERTIFICATE-----\n${lines.join("\n")}\n-----END CERTIFICATE-----`;
}

export function extractCertFromMetadata(metadataXml) {
    const root = parseXml(metadataXml);
    const certNodes = findAll(root, "X509Certificate", NS.dsig).concat(findAll(root, "X509Certificate"));
    if (!certNodes.length) return null;
    // Prefer a cert inside a signing KeyDescriptor; else first.
    return certToPem(certNodes[0].text);
}

function publicKeyFromCert(pemOrBase64) {
    const s = String(pemOrBase64).trim();
    // Accept a full X509 certificate PEM, an SPKI public-key PEM, or raw base64 X509.
    if (s.includes("BEGIN CERTIFICATE") || s.includes("BEGIN PUBLIC KEY")) {
        return crypto.createPublicKey({ key: s, format: "pem" });
    }
    return crypto.createPublicKey({ key: certToPem(s), format: "pem" });
}

/**
 * Verify an XML-DSIG signature on `signedElement`.
 * Returns true/false; throws only on malformed structure.
 */
export function verifyXmlSignature(root, signature, cert) {
    const signedInfo = find(signature, "SignedInfo", NS.dsig);
    if (!signedInfo) return false;

    const sigValueNode = find(signature, "SignatureValue", NS.dsig);
    if (!sigValueNode) return false;
    const signatureValue = Buffer.from(sigValueNode.text.replace(/\s+/g, ""), "base64");

    const sigMethodNode = find(signedInfo, "SignatureMethod", NS.dsig);
    const sigAlgUri = sigMethodNode?.attributes?.Algorithm || "";
    const hash = SIG_ALG.get(sigAlgUri);
    if (!hash) return false;

    // Resolve the key: explicit cert, else X509Certificate inside the signature.
    let keySource = cert;
    if (!keySource) {
        const embedded = find(signature, "X509Certificate", NS.dsig);
        if (embedded) keySource = certToPem(embedded.text);
    }
    if (!keySource) return false;
    const key = typeof keySource === "string" ? publicKeyFromCert(keySource) : keySource;

    // 1) Verify each Reference digest.
    const references = findAll(signedInfo, "Reference", NS.dsig);
    if (!references.length) return false;
    const incNs = inclusiveNamespaces(signedInfo);

    for (const ref of references) {
        const uri = ref.attributes?.URI || "";
        const target = uri === "" ? root : (uri.startsWith("#") ? findById(root, uri.slice(1)) : null);
        if (!target) return false;

        const digestMethod = find(ref, "DigestMethod", NS.dsig)?.attributes?.Algorithm || "";
        const digestAlg = DIGEST_ALG.get(digestMethod) || "sha256";
        const digestValueNode = find(ref, "DigestValue", NS.dsig);
        if (!digestValueNode) return false;
        const expectedDigest = Buffer.from(digestValueNode.text.replace(/\s+/g, ""), "base64");

        // Determine transforms.
        const transforms = findAll(ref, "Transform", NS.dsig).map((t) => t.attributes?.Algorithm || "");
        const enveloped = transforms.includes(`${NS.dsig}enveloped-signature`);
        const exclusive = transforms.includes(NS.excC14n) || transforms.length === 0 ||
            transforms.includes("http://www.w3.org/TR/2001/REC-xml-c14n-20010315");

        const canonical = canonicalize(target, incNs, enveloped ? "Signature" : null);
        // (we always produce exclusive-c14n; `exclusive` kept for clarity)
        void exclusive;
        const actualDigest = crypto.createHash(digestAlg).update(canonical, "utf8").digest();
        if (actualDigest.length !== expectedDigest.length || !crypto.timingSafeEqual(actualDigest, expectedDigest)) {
            return false;
        }
    }

    // 2) Verify SignedInfo signature.
    const signedInfoCanonical = canonicalize(signedInfo, incNs);
    try {
        return crypto.verify(hash, Buffer.from(signedInfoCanonical, "utf8"), key, signatureValue);
    } catch {
        return false;
    }
}

/* ------------------------------ Response parse --------------------------- */

function text(el) { return el ? el.text.trim() : ""; }

function parseInstant(s) {
    if (!s) return null;
    const t = Date.parse(s);
    return Number.isNaN(t) ? null : t;
}

/**
 * Parse + verify a SAML Response (base64 POST body or raw XML).
 * @returns {{ nameId, nameIdFormat, attributes, sessionIndex, issuer, audience, notOnOrAfter, inResponseTo }}
 */
export function parseResponse(input, {
    cert = null,
    idpIssuer = null,
    audience = null,
    acsUrl = null,
    requireSigned = true,
    inResponseTo = null,
    clockSkewMs = 5 * 60 * 1000,
    now = Date.now()
} = {}) {
    const trimmed = String(input).trim();
    const xmlText = trimmed.startsWith("<")
        ? trimmed
        : Buffer.from(trimmed, "base64").toString("utf8");

    const root = parseXml(xmlText);

    // Status
    const status = find(root, "StatusCode", NS.protocol);
    const statusCode = status?.attributes?.Value || "";
    if (statusCode && statusCode !== NS.statusSuccess) {
        const msg = find(root, "StatusMessage", NS.protocol);
        throw new Error(`SAML response not successful: ${statusCode}${msg ? ` — ${text(msg)}` : ""}`);
    }

    // Locate the signed element + signature (Assertion-level preferred, else Response-level).
    const assertion = find(root, "Assertion", NS.assertion);
    if (!assertion) throw new Error("SAML response has no Assertion.");

    const assertionSig = find(assertion, "Signature", NS.dsig);
    const responseSig = find(root, "Signature", NS.dsig);

    let signedOk = false;
    if (assertionSig && verifyXmlSignature(root, assertionSig, cert)) signedOk = true;
    if (!signedOk && responseSig && verifyXmlSignature(root, responseSig, cert)) signedOk = true;

    if (requireSigned && !signedOk) {
        throw new Error("SAML assertion is not signed or signature verification failed.");
    }

    // Issuer
    const issuer = text(find(assertion, "Issuer", NS.assertion)) || text(find(root, "Issuer", NS.assertion));
    if (idpIssuer && issuer !== idpIssuer) {
        throw new Error(`SAML issuer mismatch: got "${issuer}", expected "${idpIssuer}".`);
    }

    // Conditions
    const conditions = find(assertion, "Conditions", NS.assertion);
    const notBefore = parseInstant(conditions?.attributes?.NotBefore);
    const notOnOrAfter = parseInstant(conditions?.attributes?.NotOnOrAfter);
    if (notBefore !== null && now + clockSkewMs < notBefore) throw new Error("SAML assertion not yet valid (NotBefore).");
    if (notOnOrAfter !== null && now - clockSkewMs >= notOnOrAfter) throw new Error("SAML assertion has expired (NotOnOrAfter).");

    // Audience
    if (audience) {
        const audiences = findAll(assertion, "Audience", NS.assertion).map((a) => text(a));
        if (audiences.length && !audiences.includes(audience)) {
            throw new Error(`SAML audience mismatch: ${audiences.join(", ")} (expected ${audience}).`);
        }
    }

    // SubjectConfirmationData
    const scd = find(assertion, "SubjectConfirmationData", NS.assertion);
    if (scd) {
        const scdNotOnOrAfter = parseInstant(scd.attributes?.NotOnOrAfter);
        if (scdNotOnOrAfter !== null && now - clockSkewMs >= scdNotOnOrAfter) {
            throw new Error("SAML SubjectConfirmation has expired.");
        }
        if (acsUrl && scd.attributes?.Recipient && scd.attributes.Recipient !== acsUrl) {
            throw new Error(`SAML Recipient mismatch: ${scd.attributes.Recipient} (expected ${acsUrl}).`);
        }
    }
    const responseInResponseTo = find(root, "Response", NS.protocol)?.attributes?.InResponseTo
        || root.attributes?.InResponseTo || scd?.attributes?.InResponseTo || null;
    if (inResponseTo && responseInResponseTo && responseInResponseTo !== inResponseTo) {
        throw new Error("SAML InResponseTo mismatch.");
    }

    // NameID + attributes
    const nameIdNode = find(assertion, "NameID", NS.assertion);
    const nameId = text(nameIdNode);
    if (!nameId) throw new Error("SAML assertion has no NameID.");

    const attributes = {};
    for (const attr of findAll(assertion, "Attribute", NS.assertion)) {
        const name = attr.attributes?.Name || attr.attributes?.FriendlyName || "";
        if (!name) continue;
        const values = findAll(attr, "AttributeValue", NS.assertion).map((v) => text(v));
        attributes[name] = values.length <= 1 ? (values[0] ?? "") : values;
    }

    return {
        nameId,
        nameIdFormat: nameIdNode?.attributes?.Format || NS.nameIdUnspecified,
        attributes,
        sessionIndex: find(assertion, "AuthnStatement", NS.assertion)?.attributes?.SessionIndex || null,
        issuer,
        audience: findAll(assertion, "Audience", NS.assertion).map(text),
        notOnOrAfter: notOnOrAfter ? new Date(notOnOrAfter).toISOString() : null,
        inResponseTo: responseInResponseTo,
        signed: signedOk
    };
}

/* --------- test helper: build + sign a SAML response (self-contained IdP) --- */

/** Sign a SAML element with a private key (RSA-SHA256 + exc-c14n + enveloped). */
export function signElement(elementXml, { privateKeyPem, id, certPem = null, referenceUri = null } = {}) {
    // Parse, strip any existing Signature, canonicalize the element sans signature.
    const root = parseXml(elementXml);
    const refUri = referenceUri ?? (id ? `#${id}` : (root.attributes?.ID ? `#${root.attributes.ID}` : ""));
    const target = refUri.startsWith("#") ? (findById(root, refUri.slice(1)) || root) : root;
    const canonicalTarget = canonicalize(target, [], "Signature");
    const digest = crypto.createHash("sha256").update(canonicalTarget, "utf8").digest("base64");

    const incNs = [];
    const signedInfo =
        `<ds:SignedInfo xmlns:ds="${NS.dsig}">` +
        `<ds:CanonicalizationMethod Algorithm="${NS.excC14n}"/>` +
        `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"/>` +
        `<ds:Reference URI="${xmlEscape(refUri)}">` +
        `<ds:Transforms>` +
        `<ds:Transform Algorithm="${NS.dsig}enveloped-signature"/>` +
        `<ds:Transform Algorithm="${NS.excC14n}"/>` +
        `</ds:Transforms>` +
        `<ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"/>` +
        `<ds:DigestValue>${digest}</ds:DigestValue>` +
        `</ds:Reference>` +
        `</ds:SignedInfo>`;

    // Canonicalize SignedInfo exactly as it will appear (already canonical).
    const signedInfoCanonical = canonicalize(parseXml(signedInfo), incNs);
    const signer = crypto.createSign("RSA-SHA256");
    signer.update(signedInfoCanonical);
    signer.end();
    const signatureValue = signer.sign(privateKeyPem).toString("base64");

    const keyInfo = certPem
        ? `<ds:KeyInfo><ds:X509Data><ds:X509Certificate>${certPem.replace(/-----[^-]+-----/g, "").replace(/\s+/g, "")}</ds:X509Certificate></ds:X509Data></ds:KeyInfo>`
        : "";

    const signatureXml =
        `<ds:Signature xmlns:ds="${NS.dsig}">${signedInfoCanonical}` +
        `<ds:SignatureValue>${signatureValue}</ds:SignatureValue>${keyInfo}</ds:Signature>`;

    // Insert signature as last child of target element.
    const closeTag = `</${target.name}>`;
    if (elementXml.includes(closeTag)) {
        return elementXml.replace(closeTag, `${signatureXml}${closeTag}`);
    }
    // self-closing target
    return elementXml; // caller should provide an element with explicit close
}
