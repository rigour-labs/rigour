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
