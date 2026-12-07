import React, { useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, CircleArrowRight, Coins, Copy, Droplet, Flame,
    Layers3, Repeat2, Rocket, ScanSearch, Server, Wallet as WalletIcon } from 'lucide-react';
import { identity, TokenMark } from './board.jsx';
import './ecosystem.css';

const integers = new Intl.NumberFormat('en-US');
const apps = [
    ['wallet', WalletIcon, 'Wallet', 'Create, restore, and use a Falcon‑512 wallet.'],
    ['faucet', Droplet, 'Faucet', 'Claim QUANTANA for a new wallet.'],
    ['launchpad', Rocket, 'Launchpad', 'Launch tokens and trade on their bonding curves.'],
    ['dex', Coins, 'DEX', 'Swap tokens in graduated Raydium pools.'],
    ['explorer', ScanSearch, 'Explorer', 'Inspect finalized blocks, transactions, and accounts.'],
    ['bridge', Layers3, 'Bridge', 'Check the Solana ↔ Quantana route.'],
];

export function Ecosystem({ links, follow, supplyAtoms, validatorRewards }) {
    const atoms = supplyAtoms ? BigInt(supplyAtoms) : null;
    const supply = atoms === null ? '—' : `${integers.format(atoms / 1_000_000_000n)}.${String(atoms % 1_000_000_000n).padStart(9, '0').slice(0, 3)}`;
    return <section id="ecosystem" aria-labelledby="ecosystem-title">
        <div className="network-heading" data-reveal=""><div><h2 id="ecosystem-title">Ecosystem</h2>
            <p>Get a wallet, launch a token, trade, and follow each transaction on Quantana.</p></div></div>
        <div className="ecosystem-console" data-reveal="">
            <ul className="ecosystem-apps" aria-label="Quantana apps">
                {apps.map(([id, Icon, name, description]) => <li key={id}><a href={links[id]} onClick={id === 'explorer' ? undefined : follow}>
                    <Icon size={19} aria-hidden="true"/><span><strong>{name}</strong><small>{description}</small></span><ArrowUpRight size={16} aria-hidden="true"/>
                </a></li>)}
            </ul>
            <div className="economy-flow">
                <h3>How QUANTANA moves</h3>
                <ol aria-label="QUANTANA fee flow">
                    <li><Rocket size={16}/><span>Launch tokens</span><ArrowDown size={15}/></li>
                    <li><Coins size={16}/><span>Trade and graduate to the DEX</span><ArrowDown size={15}/></li>
                    <li><WalletIcon size={16}/><span>Pay network fees in <b>QUANTANA</b></span></li>
                </ol>
                <div className="economy-split" aria-label="Network base fee distribution">
                    <div><Flame size={17}/><strong>50%</strong><span>Base fee burned</span></div>
                    <div><Server size={17}/><strong>50%</strong><span>Base fee to the leader</span></div>
                </div>
                <p>Priority fees go to the leader. {validatorRewards ? 'Launchpad and DEX operations also burn 0.5 QUANTANA and pay 0.5 QUANTANA into the validator funding account.'
                    : 'Launchpad operations also pay a separate 1 QUANTANA fee to the treasury.'}</p>
                <div className="economy-loop"><Repeat2 size={17} aria-hidden="true"/>Use QUANTANA for the next launch or trade.</div>
                <dl><div><dt>Finalized native supply</dt><dd>{supply} <small>QUANTANA</small></dd></div></dl>
            </div>
        </div>
    </section>;
}

function AppHeading({ children, description }) {
    return <header className="ecosystem-page-heading"><h1>{children}</h1><p>{description}</p></header>;
}

export function WalletPage({ wallet, balanceReady, balance, empty, wrapped, faucet, links, follow, openWallet, send, unwrap }) {
    const [copiedAddress, setCopiedAddress] = useState(null);
    const needsFunds = wallet && balanceReady && empty && faucet;
    return <section className="ecosystem-page ecosystem-tool">
        <AppHeading description="Manage your Falcon‑512 account on Quantana.">Wallet</AppHeading>
        <div className="panel ecosystem-panel">
            <dl className="ecosystem-balance"><div><dt>Native balance</dt><dd>{balanceReady ? balance : '—'} <small>QUANTANA</small></dd></div></dl>
            {wallet && <div className="copy-row"><span className="mono">{wallet.address}</span><button type="button" className="icon-btn" aria-label="Copy wallet address" onClick={async () => {
                await navigator.clipboard.writeText(wallet.address);
                setCopiedAddress(wallet.address);
            }}><Copy size={17}/></button>{copiedAddress === wallet.address && <span role="status">Copied</span>}</div>}
            <div className="ecosystem-actions">
                {needsFunds && <a className="primary" href={links.faucet} onClick={follow}>Get QUANTANA <ArrowRight size={16}/></a>}
                <button className={needsFunds ? 'secondary' : 'primary'} type="button" onClick={wallet ? send : openWallet}>
                {wallet ? 'Send QUANTANA' : 'Open Falcon wallet'} <ArrowRight size={16}/></button>
                {wallet && <button className="secondary" type="button" onClick={openWallet}>Manage wallet</button>}
                {wrapped > 0n && <button className="secondary" type="button" onClick={unwrap}>Unwrap wQUANTANA</button>}
                {faucet && !needsFunds && <a className="secondary" href={links.faucet} onClick={follow}>Faucet</a>}</div>
            {wallet && <a className="ecosystem-link" href={`${links.explorer}/address/${wallet.address}`}>View account in Explorer <ArrowUpRight size={14}/></a>}
        </div>
    </section>;
}

export function FaucetClaim({ wallet, openWallet, claim, explorer, label = 'Claim QUANTANA', disabled, primary, onClaimed }) {
    const [status, setStatus] = useState(null);
    const [working, setWorking] = useState(false);
    const ownStatus = status?.address === wallet?.address ? status : null;
    async function requestFunds() {
        if (!wallet) return openWallet();
        if (working) return;
        setWorking(true);
        try { setStatus({ address: wallet.address, ...await claim(wallet) }); }
        catch (error) { setStatus({ address: wallet.address, error: error.message }); }
        finally { setWorking(false); }
    }
    return <div className="faucet-claim">
        <button type="button" className={primary ? 'primary' : 'secondary'} disabled={disabled || working || Boolean(ownStatus?.signature)} onClick={requestFunds}>
            {working ? 'Checking claim…' : ownStatus?.signature ? 'Claimed' : wallet ? label : 'Open Falcon wallet'} <ArrowRight size={16}/>
        </button>
        {ownStatus?.error && <p className="error small" role="alert">{ownStatus.error}</p>}
        {ownStatus?.signature && <>
            <a className="ecosystem-link" href={`${explorer}/tx/${ownStatus.signature}`}>
                {ownStatus.alreadyClaimed ? 'View previous claim' : 'View faucet transfer'} <ArrowUpRight size={14}/></a>
            {onClaimed}
        </>}
    </div>;
}

export function FaucetPage({ config, wallet, openWallet, claim, links, follow, drip, restoring }) {
    return <section className="ecosystem-page ecosystem-tool">
        <AppHeading description="Get a small amount of native QUANTANA to try the network.">Faucet</AppHeading>
        <div className="panel ecosystem-panel">
            <dl className="ecosystem-balance"><div><dt>One claim per Falcon wallet</dt><dd>{drip ?? '—'} <small>QUANTANA</small></dd></div></dl>
            {wallet && <p className="ecosystem-address mono">{wallet.address}</p>}
            <FaucetClaim wallet={wallet} openWallet={openWallet} claim={claim} explorer={links.explorer}
                primary disabled={!config?.faucet || restoring} onClaimed={<a className="ecosystem-link" href={links.launchpad} onClick={follow}>Browse Launchpad <ArrowRight size={14}/></a>}/>
            {config && !config.faucet && <p className="muted" role="status">Faucet unavailable.</p>}
        </div>
    </section>;
}

export function DexPage({ markets, ready, links, follow }) {
    const [search, setSearch] = useState('');
    const pools = markets.filter(market => market.pool);
    const needle = search.trim().toLowerCase();
    const rows = pools.filter(market => {
        const label = identity(market);
        return [label.name, label.symbol, market.mint, market.pool].some(value => value.toLowerCase().includes(needle));
    });
    return <section className="ecosystem-page">
        <AppHeading description="Swap against graduated Raydium pools on Quantana.">DEX</AppHeading>
        <div className="panel dex-list"><div className="dex-list-head"><h2>Liquidity pools</h2>
            <input type="search" aria-label="Search liquidity pools" placeholder="Search name, mint, or pool" value={search} onChange={event => setSearch(event.target.value)}/></div>
            {rows.length ? <ul aria-label="Raydium pools">{rows.map(market => {
                const label = identity(market);
                return <li key={market.curve}><a href={`${links.dex}?market=${market.curve}`} onClick={follow}>
                    <TokenMark market={market}/><span><strong>{label.symbol} / QUANTANA</strong><small>{label.name}</small></span>
                    <span>Trade <CircleArrowRight size={17}/></span></a></li>;
            })}</ul> : <div className="dex-empty"><p role="status">{!ready ? 'Reading Raydium pools…' : pools.length ? 'No pools match this search.' : 'No coins have graduated to Raydium yet.'}</p>
                {ready && !pools.length && <a className="secondary" href={links.launchpad} onClick={follow}>Browse Launchpad <ArrowRight size={15}/></a>}</div>}
        </div>
    </section>;
}
