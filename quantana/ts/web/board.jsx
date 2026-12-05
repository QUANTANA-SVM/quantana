// The create → featured coin → search → card grid flow adapts Home.jsx from
// bharathbabu3017/pump-fun-clone-evm (eb2684db482d28bb9b5d865f316fb6234e642655).
// See BOARD-LICENSE for the upstream MIT notice. Coin data and artwork are local to Quantana.
import React, { useState } from 'react';
import { ArrowRight, ArrowUpRight, Crown, Plus, Search, SlidersHorizontal } from 'lucide-react';
import { CAP, QTA } from '../launchpad-client.mjs';

const funding = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const raised = coin => BigInt(coin.raisedAtoms);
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

export function Board({ coins, open, create, ready }) {
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [sort, setSort] = useState('raised');
    const leader = coins.filter(coin => !coin.pool).sort((a, b) => Number(raised(b) - raised(a)) || a.mint.localeCompare(b.mint))[0];
    const needle = search.trim().toLowerCase();
    const visible = coins.filter(coin => {
        const { name, symbol } = identity(coin);
        return `${name} ${symbol} ${coin.mint}`.toLowerCase().includes(needle) &&
            (filter === 'all' || (filter === 'pool' ? coin.pool : !coin.pool));
    }).sort((a, b) => sort === 'name' ? identity(a).name.localeCompare(identity(b).name) : Number(raised(b) - raised(a)));

    return <div className="coin-board">
        <section className="board-intro">
            <button type="button" className="primary" disabled={!ready} onClick={create}><Plus size={19}/>Launch a coin</button>
        </section>
        {leader && <section className="king-section" aria-labelledby="king-title">
            <h1 id="king-title"><Crown aria-hidden="true" size={21}/> King of the Hill</h1>
            <CoinLink coin={leader} open={open} className="curve-leader">
                <TokenMark market={leader} size="poster"/>
                <div className="leader-copy"><h2>{identity(leader).name} <small>{identity(leader).symbol}</small></h2>
                    {identity(leader).description && <p className="card-description">{identity(leader).description}</p>}
                    <CoinProgress coin={leader}/>
                </div>
                <div className="leader-action"><div><span>Raised</span><strong>{funding.format(Number(raised(leader)) / Number(QTA))} QTA</strong></div><span className="leader-arrow" aria-hidden="true"><ArrowUpRight size={23}/></span></div>
            </CoinLink>
        </section>}
        <section className="board-list" aria-labelledby="board-title">
            <h2 id="board-title">Coin board</h2>
            <div className="board-controls">
                <div className="filters" aria-label="Filter by market stage">{[['all','All coins'],['curve','On curve'],['pool','Raydium']].map(([value, name]) =>
                    <button key={value} type="button" className={filter === value ? 'on' : ''} aria-pressed={filter === value} onClick={() => setFilter(value)}>{name}</button>)}</div>
                <div className="board-tools"><label className="search"><Search size={16}/><input type="search" aria-label="Search coins" placeholder="Name, ticker or mint" value={search} onChange={event => setSearch(event.target.value)}/></label>
                    <label className="board-sort"><SlidersHorizontal size={15}/><select aria-label="Sort coins" value={sort} onChange={event => setSort(event.target.value)}><option value="raised">Most raised</option><option value="name">Name A–Z</option></select></label></div>
            </div>
            {visible.length > 0 ? <div className="coin-grid">
                {visible.map(coin => <CoinLink key={coin.curve} coin={coin} open={open} className="coin-card">
                    <div className="coin-card-head"><TokenMark market={coin} size="board-mark"/>
                        <div className="coin-card-copy"><h3>{identity(coin).name}</h3><span>{identity(coin).symbol}</span>
                            {identity(coin).description && <p className="card-description">{identity(coin).description}</p>}
                        </div><ArrowRight size={17}/>
                    </div>
                    <div className="coin-card-data"><span className={`stage ${coin.pool ? 'graduated' : ''}`}><i/>{stage(coin)}</span><strong>{funding.format(Number(raised(coin)) / Number(QTA))} QTA <small>raised</small></strong></div>
                    <CoinProgress coin={coin}/>
                </CoinLink>)}
            </div> : <p className="table-empty" role="status">{!ready ? 'Loading coins…' : coins.length ? 'No coins match these filters.' : 'Launched coins will appear here.'}</p>}
        </section>
    </div>;
}
