import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { signElement, parseResponse, spMetadata, buildAuthnRequest, NS, verifyXmlSignature, extractCertFromMetadata } from "../src/auth/saml.js";
import { parseXml, find } from "../src/auth/xml.js";

function keypair() {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
    return {
        privateKeyPem: privateKey.export({ type: "pkcs8", format: "pem" }),
        publicKeyPem: publicKey.export({ type: "spki", format: "pem" })
    };
}

function makeResponse({ privateKeyPem, nameId = "teacher@school.edu", roles = ["admin"], idpIssuer = "https://idp.example.com", audience = "https://br.example.com", acsUrl = "https://br.example.com/auth/saml/acs", notOnOrAfter } = {}) {
    const now = new Date().toISOString();
    const later = notOnOrAfter || new Date(Date.now() + 5 * 60 * 1000).toISOString();
    const assertion =
        `<saml:Assertion xmlns:saml="${NS.assertion}" ID="a1" Version="2.0" IssueInstant="${now}">` +
        `<saml:Issuer>${idpIssuer}</saml:Issuer>` +
        `<saml:Subject><saml:NameID Format="${NS.nameIdEmail}">${nameId}</saml:NameID>` +
        `<saml:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
        `<saml:SubjectConfirmationData NotOnOrAfter="${later}" Recipient="${acsUrl}"/></saml:SubjectConfirmation></saml:Subject>` +
        `<saml:Conditions NotBefore="${now}" NotOnOrAfter="${later}"><saml:AudienceRestriction><saml:Audience>${audience}</saml:Audience></saml:AudienceRestriction></saml:Conditions>` +
        `<saml:AuthnStatement AuthnInstant="${now}" SessionIndex="s1"><saml:AuthnContext><saml:AuthnContextClassRef>x</saml:AuthnContextClassRef></saml:AuthnContext></saml:AuthnStatement>` +
        `<saml:AttributeStatement><saml:Attribute Name="role"><saml:AttributeValue>${roles.join(",")}</saml:AttributeValue></saml:Attribute></saml:AttributeStatement>` +
        `</saml:Assertion>`;
    const signed = signElement(assertion, { privateKeyPem, id: "a1" });
    return `<samlp:Response xmlns:samlp="${NS.protocol}" ID="r1" Version="2.0" IssueInstant="${now}" InResponseTo="_req1">` +
        `<saml:Issuer xmlns:saml="${NS.assertion}">${idpIssuer}</saml:Issuer>` +
        `<samlp:Status><samlp:StatusCode Value="${NS.statusSuccess}"/></samlp:Status>${signed}</samlp:Response>`;
}

test("SP metadata is well-formed XML with SPSSODescriptor + ACS", () => {
    const xml = spMetadata({ entityId: "https://br.example.com", acsUrl: "https://br.example.com/auth/saml/acs" });
    const root = parseXml(xml);
    assert.equal(root.local, "EntityDescriptor");
    assert.ok(find(root, "SPSSODescriptor"));
    assert.ok(find(root, "AssertionConsumerService"));
    assert.ok(find(root, "NameIDFormat"));
});

test("buildAuthnRequest produces a deflated HTTP-Redirect SAMLRequest", () => {
    const { url, samlRequest } = buildAuthnRequest({ idpSsoUrl: "https://idp.example.com/sso", entityId: "br", acsUrl: "https://br/acs" });
    assert.match(url, /^https:\/\/idp\.example\.com\/sso\?/);
    assert.ok(new URL(url).searchParams.get("SAMLRequest"));
    assert.ok(samlRequest.length > 0);
});

test("signed response verifies + extracts NameID, attributes, issuer, audience", () => {
    const { privateKeyPem, publicKeyPem } = keypair();
    const resp = makeResponse({ privateKeyPem });
    const out = parseResponse(resp, { cert: publicKeyPem, idpIssuer: "https://idp.example.com", audience: "https://br.example.com", acsUrl: "https://br.example.com/auth/saml/acs" });
    assert.equal(out.signed, true);
    assert.equal(out.nameId, "teacher@school.edu");
    assert.equal(out.issuer, "https://idp.example.com");
    assert.deepEqual(out.audience, ["https://br.example.com"]);
    assert.ok(out.attributes.role.includes("admin") || out.attributes.role === "admin");
    assert.equal(out.sessionIndex, "s1");
});

test("tampered signed content is rejected", () => {
    const { privateKeyPem, publicKeyPem } = keypair();
    const resp = makeResponse({ privateKeyPem });
    const tampered = resp.replace("teacher@school.edu", "attacker@evil.com");
    assert.throws(() => parseResponse(tampered, { cert: publicKeyPem }), /signature|signed/i);
});

test("unsigned assertion is rejected when requireSigned", () => {
    const xml = `<samlp:Response xmlns:samlp="${NS.protocol}" xmlns:saml="${NS.assertion}" Version="2.0"><samlp:Status><samlp:StatusCode Value="${NS.statusSuccess}"/></samlp:Status>` +
        `<saml:Assertion Version="2.0"><saml:Issuer>i</saml:Issuer><saml:Subject><saml:NameID>u@x</saml:NameID></saml:Subject></saml:Assertion></samlp:Response>`;
    assert.throws(() => parseResponse(xml, { requireSigned: true }), /not signed|signature/i);
    // but parseable when signatures aren't required
    const out = parseResponse(xml, { requireSigned: false });
    assert.equal(out.nameId, "u@x");
    assert.equal(out.signed, false);
});

test("expired assertion is rejected", () => {
    const { privateKeyPem, publicKeyPem } = keypair();
    const resp = makeResponse({ privateKeyPem, notOnOrAfter: new Date(Date.now() - 60 * 60 * 1000).toISOString() });
    assert.throws(() => parseResponse(resp, { cert: publicKeyPem, clockSkewMs: 0 }), /expired|NotOnOrAfter/i);
});

test("audience mismatch is rejected", () => {
    const { privateKeyPem, publicKeyPem } = keypair();
    const resp = makeResponse({ privateKeyPem, audience: "https://other.example.com" });
    assert.throws(() => parseResponse(resp, { cert: publicKeyPem, audience: "https://br.example.com" }), /audience/i);
});

test("wrong key is rejected", () => {
    const a = keypair();
    const b = keypair();
    const resp = makeResponse({ privateKeyPem: a.privateKeyPem });
    assert.throws(() => parseResponse(resp, { cert: b.publicKeyPem }), /signature|signed/i);
});

test("non-success StatusCode is rejected", () => {
    const xml = `<samlp:Response xmlns:samlp="${NS.protocol}" Version="2.0"><samlp:Status><samlp:StatusCode Value="urn:oasis:names:tc:SAML:2.0:status:Responder"/></samlp:Status></samlp:Response>`;
    assert.throws(() => parseResponse(xml, { requireSigned: false }), /not successful/i);
});

test("verifyXmlSignature returns false (not throw) for garbage", () => {
    const root = parseXml(`<a ID="x"><b/></a>`);
    assert.equal(verifyXmlSignature(root, root, "not-a-cert"), false);
});

test("extractCertFromMetadata pulls X509Certificate", () => {
    const meta = `<md:EntityDescriptor xmlns:md="urn:oasis:names:tc:SAML:2.0:metadata" xmlns:ds="http://www.w3.org/2000/09/xmldsig#" entityID="idp"><md:IDPSSODescriptor protocolSupportEnumeration="x"><md:KeyDescriptor><ds:KeyInfo><ds:X509Data><ds:X509Certificate>AAAABBBB</ds:X509Certificate></ds:X509Data></ds:KeyInfo></md:KeyDescriptor></md:IDPSSODescriptor></md:EntityDescriptor>`;
    assert.equal(extractCertFromMetadata(meta), "-----BEGIN CERTIFICATE-----\nAAAABBBB\n-----END CERTIFICATE-----");
});
