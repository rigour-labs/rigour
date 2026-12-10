/**
 * How Rigour shows and judges an address: a URL printed or stored as scheme, host and path only, whether a host is a
 * model vendor's own, and whether it is this machine.
 */

/**
 * The model vendors' own domains, which the agent CLIs call by default: a URL on one of them is the vendor's public
 * API, never a gateway, whatever variable named it.
 */
const VENDOR_DOMAINS = ['anthropic.com', 'claude.ai', 'claude.com', 'openai.com', 'chatgpt.com', 'cursor.com', 'cursor.sh'];

/** `raw` (a URL or a bare host) parsed, or undefined. */
function parsed(raw: string): URL | undefined {
    try {
        return new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`);
    } catch {
        return undefined;
    }
}

/** The vendor domain `raw` (a URL or a host) is on, or undefined. */
export function vendorDomain(raw: string): string | undefined {
    const host = parsed(raw)?.hostname.toLowerCase().replace(/\.$/, '');
    return host ? VENDOR_DOMAINS.find(domain => host === domain || host.endsWith(`.${domain}`)) : undefined;
}

/** Whether `raw` (a URL or a host) is this machine: never egress. */
export function isLoopbackHost(raw: string): boolean {
    const host = parsed(raw)?.hostname.toLowerCase();
    return !!host && (host === 'localhost' || host.endsWith('.localhost') || host === '127.0.0.1' || host === '[::1]');
}

/**
 * A URL as Rigour prints or stores it: scheme, host and path, never a user, a password, a query or a fragment (any of
 * them can hold a key or a signed token). Used for every address doctor shows and every URL a download names.
 */
export function safeAddress(raw: string): string {
    try {
        const url = new URL(raw);
        return `${url.protocol}//${url.host}${url.pathname.replace(/\/+$/, '')}`;
    } catch {
        return '(not a URL)';
    }
}
