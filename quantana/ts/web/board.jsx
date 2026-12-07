// The create → featured coin → search → card grid flow adapts Home.jsx from
// bharathbabu3017/pump-fun-clone-evm (eb2684db482d28bb9b5d865f316fb6234e642655).
// See BOARD-LICENSE for the upstream MIT notice. Coin data and artwork are local to Quantana.
import React from 'react';
import { ArrowUpRight, Crown, Search } from 'lucide-react';
import { CAP, QTA } from '../launchpad-client.mjs';

const funding = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const raised = coin => BigInt(coin.raisedAtoms);
const qtaRaised = coin => funding.format(Number(raised(coin)) / Number(QTA));
const short = address => `${address.slice(0, 4)}…${address.slice(-4)}`;
const progress = coin => Number(BigInt(coin.sold) * 1000n / CAP) / 10;
export const identity = coin => coin?.label ?? {
    name: coin ? `Coin ${coin.mint.slice(0, 4)}` : 'Coin', symbol: coin?.mint.slice(0, 4).toUpperCase() ?? '—',
};
export const stage = coin => coin?.pool ? 'Raydium' : BigInt(coin?.sold ?? 0) === CAP ? 'Ready to graduate' : 'On curve';

export function TokenMark({ market, size = '' }) {
    const variant = market ? [...market.mint.slice(0, 8)].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4 : 0;
    const image = identity(market).image ?? (market ? '/assets/coin-default.webp' : null);
    return <span aria-hidden="true" className={`token-mark tone-${variant} ${size}${image ? ' has-art' : ''}`}>
        {image ? <img src={image} alt="" decoding="async"/> : <span>{identity(market).symbol.slice(0, 2)}</span>}
    </span>;
}

function CoinProgress({ coin }) {
    const value = progress(coin);
    return <div className="board-progress"><div><span>Curve progress</span><strong>{funding.format(value)}%</strong></div>
        <progress className="progress-track" aria-label={`${identity(coin).name} curve progress`} value={value} max={100}/>
    </div>;
}

function CoinLink({ coin, className, children, open }) {
    return <a className={className} href={`/?market=${coin.curve}`} onClick={event => {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        open(coin);
    }}>{children}</a>;
}

export function Board({ coins, open, create, ready, controls, onControls, watchlist, wallet, openWallet, walletReady }) {
    const { search, filter, sort } = controls;
    const leader = coins.filter(coin => !coin.pool).sort((a, b) => Number(raised(b) - raised(a)) || a.mint.localeCompare(b.mint))[0];
    const needle = search.trim().toLowerCase();
    const visible = coins.filter(coin => {
        const { name, symbol } = identity(coin);
        if (!`${name} ${symbol} ${coin.mint}`.toLowerCase().includes(needle)) return false;
        switch (filter) {
            case 'curve': return !coin.pool;
            case 'pool': return Boolean(coin.pool);
            case 'watched': return watchlist.includes(coin.mint);
            case 'mine': return coin.creator === wallet?.address;
            default: return true;
        }
    }).sort((a, b) => sort === 'name' ? identity(a).name.localeCompare(identity(b).name) : Number(raised(b) - raised(a)));
    const empty = !ready ? 'Loading coins…' : filter === 'mine' && wallet && !needle ? 'This wallet has not launched any coins yet.'
        : filter === 'watched' && !watchlist.length ? 'Open a coin and save it to your watchlist.'
        : coins.length ? 'No coins match these filters.' : 'Launched coins will appear here.';

    return <div className="coin-board">
        <section className="board-intro">
            <a className="bracket create-link" href="/create" onClick={create}>Start a new coin</a>
        </section>
        {leader && <section className="king-section" aria-labelledby="king-title">
            <h1 id="king-title"><Crown aria-hidden="true" size={17}/> King of the Hill</h1>
            <CoinLink coin={leader} open={open} className="curve-leader">
                <TokenMark market={leader} size="poster"/>
                <div className="leader-copy">
                    <span className="card-creator" title={leader.creator}>Created by {short(leader.creator)}</span>
                    <span className="card-raised">{qtaRaised(leader)} QUANTANA raised</span>
                    <h2>{identity(leader).name} <small>({identity(leader).symbol})</small></h2>
                    {identity(leader).description && <p className="card-description">{identity(leader).description}</p>}
                    <CoinProgress coin={leader}/>
                </div>
                <ArrowUpRight className="leader-arrow" aria-hidden="true" size={16}/>
            </CoinLink>
        </section>}
        <form className="board-search" role="search" onSubmit={event => event.preventDefault()}>
            <label className="search"><Search size={16} aria-hidden="true"/><input type="search" aria-label="Search coins" placeholder="Search by name, ticker or mint" value={search} onChange={event => onControls({ ...controls, search: event.target.value })}/></label>
        </form>
        <section className="board-list" aria-labelledby="board-title">
            <div className="board-controls">
                <h2 id="board-title">Coin board</h2>
                <div className="filters" aria-label="Filter coins">{[['all','All coins'],['curve','On curve'],['pool','Raydium'],['watched','Watchlist'],['mine','My launches']].map(([value, name]) =>
                    <button key={value} type="button" className={filter === value ? 'on' : ''} aria-pressed={filter === value} onClick={() => onControls({ ...controls, filter: value })}>{name}</button>)}</div>
                <label className="board-sort">Sort by <select aria-label="Sort coins" value={sort} onChange={event => onControls({ ...controls, sort: event.target.value })}><option value="raised">Most raised</option><option value="name">Name A–Z</option></select></label>
            </div>
            {visible.length > 0 ? <div className="coin-grid">
                {visible.map(coin => <CoinLink key={coin.curve} coin={coin} open={open} className="coin-card">
                    <div className="coin-card-head"><TokenMark market={coin} size="board-mark"/>
                        <div className="coin-card-copy">
                            <span className="card-creator" title={coin.creator}>Created by {short(coin.creator)}</span>
                            <span className="card-raised">{qtaRaised(coin)} QUANTANA raised</span>
                            <h3>{identity(coin).name} <small>({identity(coin).symbol})</small></h3>
                            {identity(coin).description && <p className="card-description">{identity(coin).description}</p>}
                        </div>
                    </div>
                    <div className="coin-card-data"><span className={`stage ${coin.pool ? 'graduated' : ''}`}><i/>{stage(coin)}</span><CoinProgress coin={coin}/></div>
                </CoinLink>)}
            </div> : filter === 'mine' && !wallet
                ? <div className="dex-empty"><p>Open your wallet to see the coins you launched.</p>
                    <button className="secondary" type="button" disabled={!walletReady} onClick={openWallet}>Open Falcon wallet <ArrowUpRight size={14}/></button></div>
                : <p className="table-empty" role="status">{empty}</p>}
        </section>
    </div>;
}
