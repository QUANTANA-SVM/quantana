// The balance list and per-asset send entry adapt Sollet's BalancesList.js
// (project-serum/spl-token-wallet, 125d59f). See SOLLET-LICENSE.
import React, { useEffect, useRef, useState } from 'react';
import { ArrowDownLeft, ArrowRight, ArrowUpRight, CircleDollarSign, Copy, History, MessageSquare, RefreshCw, ShieldCheck, Wallet } from 'lucide-react';
import { NATIVE_MINT_2022 } from '@solana/spl-token';
import { TokenMark } from './board.jsx';
import { isToken2022 } from './wallet-assets.mjs';
import { WalletMessages } from './messages.jsx';
import quantanaLogo from './quantana-logo.webp';
import './wallet-page.css';

const short = value => `${value.slice(0, 6)}…${value.slice(-5)}`;
const time = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

function Receive({ address, close }) {
    const ref = useRef(null);
    const [status, setStatus] = useState('');
    useEffect(() => {
        const dialog = ref.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);
    async function copyAddress() {
        try {
            await navigator.clipboard.writeText(address);
            setStatus('Address copied.');
        } catch { setStatus('Select and copy the address below.'); }
    }
    return <dialog ref={ref} aria-labelledby="receive-title" onCancel={event => { event.preventDefault(); close(); }}>
        <section className="modal-shell wallet-receive"><header><h2 id="receive-title">Receive on Quantana</h2>
            <button type="button" className="text-button" onClick={close}>Close</button></header>
            <div className="modal-form">
                <p className="muted small">Share this address to receive native QUANTANA or supported tokens on Quantana Mainnet.</p>
                <label>Wallet address<input className="mono" readOnly value={address} onFocus={event => event.currentTarget.select()}/></label>
                <button type="button" className="primary" onClick={copyAddress}><Copy size={16}/> Copy address</button>
                <p className="muted small" role="status">{status}</p>
            </div>
        </section>
    </dialog>;
}

function Assets({ portfolio, balanceReady, balance, wrapped, links, exact, label, send, sendToken, unwrap }) {
    const assets = (portfolio?.assets ?? []).map(asset => ({ ...asset, ...label(asset) }))
        .sort((a, b) => Number(b.wrapped) - Number(a.wrapped) || a.name.localeCompare(b.name) || a.mint.localeCompare(b.mint));
    return <section className="panel wallet-table" aria-labelledby="wallet-assets-title">
        <header><h2 id="wallet-assets-title">Assets</h2><span className="muted small">Balance</span></header>
        <ul aria-label="Wallet assets">
            <li>
                <img className="wallet-asset-icon" src={quantanaLogo} alt="" width="42" height="42"/>
                <div className="wallet-asset-name"><strong>QUANTANA</strong><small>Native coin</small></div>
                <strong className="wallet-asset-balance mono">{balanceReady ? exact(balance) : '—'}</strong>
                <button type="button" className="icon-btn wallet-asset-action" aria-label="Send QUANTANA" onClick={send} disabled={!balanceReady || balance === 0n}><ArrowUpRight size={17}/></button>
            </li>
            {assets.map(asset => <li key={asset.mint}>
                {asset.coin ? <TokenMark market={asset.coin}/> : <span className="wallet-asset-icon wallet-token-icon"><CircleDollarSign size={19} aria-hidden="true"/></span>}
                <div className="wallet-asset-name"><strong>{asset.name}</strong>
                    <a href={`${links.explorer}/address/${asset.mint}`} title={asset.mint} aria-label={`View mint ${asset.mint} in Explorer`}>{isToken2022(asset) ? 'Token‑2022' : 'SPL'} · {short(asset.mint)} <ArrowUpRight size={11}/></a></div>
                <strong className="wallet-asset-balance mono" title={exact(asset.amount, 10n ** BigInt(asset.decimals))}>{exact(asset.amount, 10n ** BigInt(asset.decimals))}</strong>
                <button type="button" className="icon-btn wallet-asset-action" aria-label={`Send ${asset.symbol}`} onClick={() => sendToken(asset)}
                    disabled={!balanceReady || balance === 0n || asset.spendable === 0n}><ArrowUpRight size={17}/></button>
                {asset.mint === NATIVE_MINT_2022.toBase58() && wrapped > 0n && <button className="text-button wallet-unwrap" type="button" onClick={unwrap}>Unwrap wQUANTANA</button>}
                {asset.spendable < asset.amount && <small className="wallet-unwrap muted">Some tokens are frozen.</small>}
            </li>)}
        </ul>
        {!assets.length && <p className="wallet-empty muted small" role="status">{!portfolio ? 'Reading token balances…'
            : portfolio.assets ? 'Your SPL and Token‑2022 assets will appear here.' : 'Token balances are temporarily unavailable.'}</p>}
    </section>;
}

function ActivityList({ portfolio, explorer, address }) {
    return <section className="panel wallet-table wallet-activity" aria-labelledby="wallet-activity-title">
        <header><h2 id="wallet-activity-title">Recent activity</h2><History size={17} aria-hidden="true"/></header>
        {portfolio?.activity?.length ? <ul aria-label="Recent wallet address transactions">{portfolio.activity.map(tx => <li key={tx.signature}>
            <a href={`${explorer}/tx/${tx.signature}`} aria-label={`View transaction ${tx.signature} in Explorer`}>
                <span><strong className="mono">{short(tx.signature)}</strong><small>{tx.blockTime ? time.format(tx.blockTime * 1000) : `Slot ${tx.slot}`}</small></span>
                <span className={tx.err ? 'error small' : 'muted small'}>{tx.err ? 'Failed' : tx.confirmationStatus === 'finalized' ? 'Finalized' : 'Confirmed'}</span>
                <ArrowUpRight size={14} aria-hidden="true"/>
            </a>
        </li>)}</ul> : <p className="wallet-empty muted small" role="status">{!portfolio ? 'Reading transaction history…'
            : portfolio.activity ? 'No recent transactions for this address.' : 'Activity is temporarily unavailable.'}</p>}
        <a className="wallet-explorer" href={`${explorer}/address/${address}`}>View wallet in Explorer <ArrowUpRight size={14}/></a>
    </section>;
}

export function WalletPage({ wallet, balanceReady, balance, wrapped, portfolio, assetLabel, exact, ready, links, follow,
    openWallet, send, sendToken, unwrap, refresh, rpc, genesis, messageRegistration }) {
    const [receiveAddress, setReceiveAddress] = useState(null);
    const [showMessages, setShowMessages] = useState(false);
    return <section className="wallet-dashboard" aria-labelledby="wallet-title">
        <header className="wallet-heading">
            <div><h1 id="wallet-title">Wallet</h1><p className="muted">Quantana Mainnet</p></div>
            {wallet && <div className="ecosystem-actions">
                <button type="button" className="secondary wallet-refresh" aria-pressed={showMessages}
                    onClick={() => setShowMessages(current => !current)}>
                    {showMessages ? <Wallet size={15}/> : <MessageSquare size={15}/>} {showMessages ? 'Assets' : 'Messages'}
                </button>
                {!showMessages && <button type="button" className="secondary wallet-refresh" onClick={refresh}><RefreshCw size={15}/> Refresh</button>}
            </div>}
        </header>
        {showMessages && wallet && rpc && genesis ? <WalletMessages key={wallet.address} wallet={wallet} genesis={genesis}
            rpc={rpc} explorer={links.explorer} refreshBalance={refresh} registration={messageRegistration}/>
        : <><div className="wallet-overview">
            <div className="wallet-overview-content">
                <p className="muted">{wallet ? 'Native balance' : 'Falcon‑512 wallet'}</p>
                <p className="wallet-value mono">{wallet ? balanceReady ? exact(balance) : '—' : 'Your assets'}{wallet && <small>QUANTANA</small>}</p>
                {!wallet && <p className="wallet-locked-note muted">Create or unlock a wallet to view your assets and send on Quantana.</p>}
                <div className="ecosystem-actions wallet-actions-row">
                    {wallet ? <>
                        <button type="button" className="primary" onClick={() => setReceiveAddress(wallet.address)}><ArrowDownLeft size={17}/> Receive</button>
                        <button type="button" className="secondary" onClick={send} disabled={!balanceReady || balance === 0n}><ArrowUpRight size={17}/> Send</button>
                        <a className="secondary" href={links.bridge} onClick={follow}>Bridge <ArrowUpRight size={15}/></a>
                    </> : <button type="button" className="primary" disabled={!ready} onClick={openWallet}>Open Falcon wallet <ArrowRight size={16}/></button>}
                </div>
            </div>
        </div>
        {wallet && <>
            <div className="wallet-account"><ShieldCheck size={18} aria-hidden="true"/>
                <span className="wallet-account-label">Falcon‑512</span>
                <button type="button" className="text-button mono" aria-label="Show wallet address" title={wallet.address} onClick={() => setReceiveAddress(wallet.address)}>{short(wallet.address)} <Copy size={13}/></button>
                <button type="button" className="secondary" onClick={openWallet}><Wallet size={15}/> Manage wallet</button>
            </div>
            <div className="wallet-panels">
                <Assets portfolio={portfolio} balanceReady={balanceReady} balance={balance} wrapped={wrapped} links={links} exact={exact}
                    label={assetLabel} send={send} sendToken={sendToken} unwrap={unwrap}/>
                <ActivityList portfolio={portfolio} explorer={links.explorer} address={wallet.address}/>
            </div>
        </>}
        </>}
        {receiveAddress && receiveAddress === wallet?.address && <Receive address={receiveAddress} close={() => setReceiveAddress(null)}/>}
    </section>;
}
