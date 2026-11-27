/**
 * Minimal, dependency-free XML parser + Exclusive Canonicalization (exc-C14N)
 * — just enough for SAML 2.0 XML-DSIG signature verification.
 *
 * Node tree: { name, prefix, local, namespace, attributes, children, text, ... }
 * `attributes` is a plain object name->value (namespaces kept as `xmlns`,
 * `xmlns:pfx` keys). Namespace scope is resolved during parsing into
 * `namespace` + `namespaces` (a Map) for canonicalization.
 *
 * Not a general-purpose XML library: no DTD, no entity expansion beyond the
 * five built-ins + numeric character references, comments/PIs are dropped,
 * CDATA is preserved as text.
 */

const BUILTIN_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };

function decodeEntities(text) {
    return text.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (_, ent) => {
        if (ent[0] === "#") {
            const code = ent[1] === "x" || ent[1] === "X"
                ? parseInt(ent.slice(2), 16)
                : parseInt(ent.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : "";
        }
        return BUILTIN_ENTITIES[ent] ?? "";
    });
}

function splitName(name) {
    const i = name.indexOf(":");
    if (i < 0) return { prefix: "", local: name };
    return { prefix: name.slice(0, i), local: name.slice(i + 1) };
}

/** Parse XML text into a root element node. Throws on malformed input. */
export function parseXml(input) {
    const src = String(input);
    let pos = 0;
    const len = src.length;

    function error(msg) { throw new Error(`XML parse error at ${pos}: ${msg}`); }

    function readUntil(marker) {
        const i = src.indexOf(marker, pos);
        if (i < 0) error(`unterminated, expected ${marker}`);
        const out = src.slice(pos, i);
        pos = i + marker.length;
        return out;
    }

    // Straightforward recursive scanner (tracks self-closing + namespace scope).
    pos = 0;
    // Skip leading whitespace, XML prolog <?xml?>, processing instructions, comments.
    for (;;) {
        while (pos < len && /\s/.test(src[pos])) pos += 1;
        if (src.startsWith("<?", pos)) { readUntilFrom("<?", "?>"); continue; }
        if (src.startsWith("<!--", pos)) { readUntilFrom("<!--", "-->"); continue; }
        if (src.startsWith("<!DOCTYPE", pos) || src.startsWith("<!doctype", pos)) { readUntilFrom("<!", ">"); continue; }
        break;
    }
    return scanElement(new Map(), null);

    function scanElement(parentNamespaces, parent) {
        if (src[pos] !== "<") error("expected element");
        pos += 1;
        const nameMatch = /^[^\s/>]+/.exec(src.slice(pos));
        if (!nameMatch) error("missing element name");
        const name = nameMatch[0];
        pos += name.length;

        const attributes = {};
        const namespaces = new Map(parentNamespaces);

        for (;;) {
            while (pos < len && /\s/.test(src[pos])) pos += 1;
            if (pos >= len) error("unterminated tag");
            let selfClosed = false;
            if (src.startsWith("/>", pos)) { pos += 2; selfClosed = true; }
            if (selfClosed) {
                const { prefix, local } = splitName(name);
                return makeNode(name, prefix, local, attributes, namespaces, parent, true);
            }
            if (src[pos] === ">") { pos += 1; break; }

            const attrMatch = /^[^\s=/>]+/.exec(src.slice(pos));
            if (!attrMatch) error("bad attribute");
            const attrName = attrMatch[0];
            pos += attrName.length;
            while (pos < len && /\s/.test(src[pos])) pos += 1;
            if (src[pos] !== "=") error("attribute missing =");
            pos += 1;
            while (pos < len && /\s/.test(src[pos])) pos += 1;
            const quote = src[pos];
            if (quote !== '"' && quote !== "'") error("attribute value not quoted");
            pos += 1;
            const valueEnd = src.indexOf(quote, pos);
            if (valueEnd < 0) error("unterminated attribute value");
            const value = decodeEntities(src.slice(pos, valueEnd));
            pos = valueEnd + 1;

            if (attrName === "xmlns") namespaces.set("", value);
            else if (attrName.startsWith("xmlns:")) namespaces.set(attrName.slice(6), value);
            else attributes[attrName] = value;
        }

        const { prefix, local } = splitName(name);
        const node = makeNode(name, prefix, local, attributes, namespaces, parent, false);
        const textParts = [];

        // children + text until matching close tag
        for (;;) {
            if (pos >= len) error("unterminated element");

            if (src.startsWith("</", pos)) {
                pos += 2;
                const closeName = /^[^\s>]+/.exec(src.slice(pos))?.[0] || "";
                pos += closeName.length;
                while (pos < len && src[pos] !== ">") pos += 1;
                pos += 1; // '>'
                break;
            }

            if (src.startsWith("<!--", pos)) { readUntilFrom("<!--", "-->"); continue; }
            if (src.startsWith("<![CDATA[", pos)) {
                pos += 9;
                const end = src.indexOf("]]>", pos);
                if (end < 0) error("unterminated CDATA");
                textParts.push(src.slice(pos, end));
                node.children.push({ type: "text", text: src.slice(pos, end) });
                pos = end + 3;
                continue;
            }
            if (src.startsWith("<?", pos)) { readUntilFrom("<?", "?>"); continue; }
            if (src.startsWith("<!", pos)) { readUntilFrom("<!", ">"); continue; }

            if (src[pos] === "<") {
                const child = scanElement(namespaces, node);
                node.children.push(child);
                continue;
            }

            // text
            const nextTag = src.indexOf("<", pos);
            const rawText = nextTag < 0 ? src.slice(pos) : src.slice(pos, nextTag);
            pos = nextTag < 0 ? len : nextTag;
            const decoded = decodeEntities(rawText);
            if (decoded.length) {
                textParts.push(decoded);
                node.children.push({ type: "text", text: decoded });
            }
        }

        node.text = textParts.join("");
        return node;
    }

    function readUntilFrom(open, close) {
        const i = src.indexOf(close, pos + open.length);
        if (i < 0) error(`unterminated ${open}`);
        pos = i + close.length;
    }

    function makeNode(name, prefix, local, attributes, namespaces, parent, selfClosed) {
        return {
            type: "element",
            name, prefix, local,
            namespace: namespaces.get(prefix) || "",
            attributes,
            namespaces,
            children: [],
            text: "",
            parent: parent || null,
            selfClosed
        };
    }
}

/** Find all descendant elements with a given local name. */
export function findAll(node, localName, ns) {
    const out = [];
    (function walk(n) {
        if (n.type === "element") {
            if (n.local === localName && (ns === undefined || n.namespace === ns)) out.push(n);
            for (const c of n.children) walk(c);
        } else if (n.children) {
            for (const c of n.children) walk(c);
        }
    })(node);
    return out;
}

/** First descendant element with a local name. */
export function find(node, localName, ns) {
    return findAll(node, localName, ns)[0] || null;
}

/* ------------------------------ exc-C14N ------------------------------ */

function escapeAttr(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/"/g, "&quot;")
        .replace(/\t/g, "&#x9;")
        .replace(/\n/g, "&#xA;")
        .replace(/\r/g, "&#xD;");
}

function escapeText(value) {
    return value
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/\r/g, "&#xD;");
}

function attrNamespace(attrName, namespaces) {
    const { prefix } = splitName(attrName);
    if (!prefix) return ""; // unprefixed attributes have no namespace
    return namespaces.get(prefix) || "";
}

/**
 * Exclusive canonicalization (approximates http://www.w3.org/2001/10/xml-exc-c14n#).
 * Renders namespace declarations that are visibly utilized in the subtree,
 * sorts attributes, normalizes empty elements + escaping. Good enough for
 * SAML assertions produced by mainstream IdPs; self-consistent for signing.
 */
export function canonicalize(node, inclusiveNamespaces = [], excludeLocal = null) {
    const inclusive = new Set(inclusiveNamespaces);

    function renderElement(n, renderedNs, isRoot) {
        const name = n.name;
        const out = [`<${name}`];

        // Determine namespaces to render: those visibly used by this element +
        // its attributes + inclusive set, minus already-rendered (in exclusive
        // c14n, re-declare on this element if used here and not rendered above).
        const usedPrefixes = new Set();
        usedPrefixes.add(n.prefix || "");
        for (const attrName of Object.keys(n.attributes)) {
            const { prefix } = splitName(attrName);
            if (prefix) usedPrefixes.add(prefix);
        }
        for (const p of inclusive) usedPrefixes.add(p);

        const nsToRender = new Map();
        for (const pfx of usedPrefixes) {
            const uri = n.namespaces.get(pfx);
            if (uri === undefined) continue;
            // render if not identical to what's already rendered from ancestors
            if (renderedNs.get(pfx) !== uri) nsToRender.set(pfx, uri);
            else if (isRoot && !renderedNs.has(pfx)) nsToRender.set(pfx, uri);
        }

        const nsEntries = [...nsToRender.entries()].sort((a, b) => {
            if (a[0] === b[0]) return 0;
            if (a[0] === "") return -1;
            if (b[0] === "") return 1;
            return a[0] < b[0] ? -1 : 1;
        });

        for (const [pfx, uri] of nsEntries) {
            out.push(` ${pfx ? `xmlns:${pfx}` : "xmlns"}="${escapeAttr(uri)}"`);
        }

        const childRenderedNs = new Map(renderedNs);
        for (const [pfx, uri] of nsEntries) childRenderedNs.set(pfx, uri);

        // attributes sorted by (namespace, local)
        const attrs = Object.keys(n.attributes).map((attrName) => ({
            name: attrName,
            ns: attrNamespace(attrName, n.namespaces),
            value: n.attributes[attrName]
        }));
        attrs.sort((a, b) => (a.ns === b.ns ? (a.name < b.name ? -1 : a.name > b.name ? 1 : 0) : a.ns < b.ns ? -1 : 1));

        for (const a of attrs) out.push(` ${a.name}="${escapeAttr(a.value)}"`);

        // children
        const kids = n.children.filter((c) =>
            (c.type === "element" && !(excludeLocal && c.local === excludeLocal)) || (c.text && c.text.length));
        if (!kids.length) {
            out.push("></" + name + ">"); // exclusive c14n expands empty elements
            return out.join("");
        }
        out.push(">");
        for (const c of n.children) {
            if (c.type === "element") {
                if (excludeLocal && c.local === excludeLocal) continue; // e.g. drop ds:Signature for enveloped transform
                out.push(renderElement(c, childRenderedNs, false));
            } else if (c.text) out.push(escapeText(c.text));
        }
        out.push(`</${name}>`);
        return out.join("");
    }

    return renderElement(node, new Map(), true);
}
