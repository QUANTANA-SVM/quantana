export const coinLinkFields = [
    { key: 'website', label: 'Website', placeholder: 'https://example.com' },
    { key: 'x', label: 'X', placeholder: 'https://x.com/yourcoin', hosts: ['x.com', 'twitter.com', 'www.x.com', 'www.twitter.com'] },
    { key: 'telegram', label: 'Telegram', placeholder: 'https://t.me/yourcoin', hosts: ['t.me', 'telegram.me'] },
];

export function coinLinks(input = {}) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid social links.');
    return Object.fromEntries(coinLinkFields.flatMap(({ key, label, hosts }) => {
        const value = input[key];
        if (value === undefined || value === '') return [];
        if (typeof value !== 'string' || value.length > 200) throw new Error(`Enter a valid ${label} link.`);
        const url = URL.parse(value);
        if (!url || url.protocol !== 'https:' || url.username || url.password || (hosts && !hosts.includes(url.hostname)) || url.href.length > 200) {
            throw new Error(`Enter a valid HTTPS link for ${label}.`);
        }
        return [[key, url.href]];
    }));
}
