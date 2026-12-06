export const SITE_HOST = 'quantana.technology';
export const LAUNCHPAD_HOST = `launchpad.${SITE_HOST}`;
export const BRIDGE_HOST = `bridge.${SITE_HOST}`;
export const EXPLORER_HOST = `explorer.${SITE_HOST}`;

const launchpadPaths = ['/', '/board', '/create'];
const bridgePaths = ['/', '/bridge'];
const legacyPaths = [...launchpadPaths, '/bridge'];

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
        market: query.get('market'),
    };
}

export function siteLinks({ hostname }, useSubdomains) {
    if (hostname === LAUNCHPAD_HOST || hostname === BRIDGE_HOST || (hostname === SITE_HOST && useSubdomains)) {
        return {
            home: `https://${SITE_HOST}/`,
            launchpad: `https://${LAUNCHPAD_HOST}/`,
            bridge: `https://${BRIDGE_HOST}/`,
            explorer: `https://${EXPLORER_HOST}/explorer`,
        };
    }
    return { home: '/', launchpad: '/board', bridge: '/bridge', explorer: '/explorer' };
}
