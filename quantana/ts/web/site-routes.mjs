export const SITE_HOST = 'quantana.technology';
export const LAUNCHPAD_HOST = `launchpad.${SITE_HOST}`;
export const BRIDGE_HOST = `bridge.${SITE_HOST}`;
export const EXPLORER_HOST = `explorer.${SITE_HOST}`;

const launchpadPaths = ['/', '/board', '/create'];
const bridgePaths = ['/', '/bridge'];
const ecosystemPaths = ['/wallet', '/faucet', '/dex'];
const legacyPaths = [...launchpadPaths, '/bridge', ...ecosystemPaths];

export function isAppPage(hostname, pathname) {
    if (hostname === EXPLORER_HOST) return false;
    if (hostname === LAUNCHPAD_HOST) return launchpadPaths.includes(pathname);
    if (hostname === BRIDGE_HOST) return bridgePaths.includes(pathname);
    return legacyPaths.includes(pathname);
}

export function readRoute({ hostname, pathname, search }) {
    const query = new URLSearchParams(search);
    return {
        home: hostname !== LAUNCHPAD_HOST && hostname !== BRIDGE_HOST && pathname === '/' && !query.has('market'),
        create: pathname === '/create',
        bridge: hostname === BRIDGE_HOST || pathname === '/bridge',
        wallet: pathname === '/wallet',
        faucet: pathname === '/faucet',
        dex: pathname === '/dex',
        market: query.get('market'),
    };
}

export function siteLinks({ hostname }, useSubdomains) {
    const ecosystem = Object.fromEntries(ecosystemPaths.map(path => [path.slice(1), path]));
    if (hostname === LAUNCHPAD_HOST || hostname === BRIDGE_HOST || (hostname === SITE_HOST && useSubdomains)) {
        return {
            ...Object.fromEntries(ecosystemPaths.map(path => [path.slice(1), `https://${SITE_HOST}${path}`])),
            home: `https://${SITE_HOST}/`,
            launchpad: `https://${LAUNCHPAD_HOST}/`,
            bridge: `https://${BRIDGE_HOST}/`,
            explorer: `https://${EXPLORER_HOST}/explorer`,
        };
    }
    return { ...ecosystem, home: '/', launchpad: '/board', bridge: '/bridge', explorer: '/explorer' };
}
