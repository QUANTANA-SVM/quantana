import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, Bookmark, Check, ChevronDown, CircleHelp, Dice1, Dice2, Dice3, Dice4, Dice5, Dice6,
    CodeXml, Copy, ImagePlus, LockKeyhole, ShieldCheck, Wallet as WalletIcon, X } from 'lucide-react';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { CAP, LEGACY_MIGRATION_QUOTE, MIGRATION_RENT_BUDGET, QTA, connectLaunchpad, reserveAt } from '../launchpad-client.mjs';
import { authorize, labelScope } from './proofs.mjs';
import { Board, identity, stage, TokenMark } from './board.jsx';
import { Bridge } from './bridge.jsx';
import { NetworkLanding } from './landing.jsx';
import { DexPage } from './ecosystem.jsx';
import { WalletPage } from './wallet-page.jsx';
import { useMessageRegistration } from './messages.jsx';
import { isToken2022, readAssets, readWalletActivity, tokenTransfer, walletReader } from './wallet-assets.mjs';
import quantanaLogo from './quantana-logo.webp';
import { LAUNCHPAD_HOST, readRoute, siteLinks } from './site-routes.mjs';
import { DESCRIPTION_LIMIT } from './coin-media.mjs';
import { coinLinkFields, coinLinks } from './coin-links.mjs';
import { prepareCoinImage } from './image-upload.mjs';
import { budgetToFinishCurve, buyForBudget } from './curve-quote.mjs';
import { deviceWalletSlot } from './device-wallet.mjs';
import { downloadRecoveryCode, downloadVault, hasRecoveryCode, localVaults, lockDeviceWallet, makeVault, newRecoveryCode,
    openLocalVault, restoreDeviceWallet, restoreVault, storedVault } from './vault.mjs';
import '@fontsource-variable/inter/wght.css';
import '@fontsource-variable/geist-mono/wght.css';
import './app.css';
import './landing-motion.css';

const TOK = 1_000_000n;
const diceFaces = [Dice1, Dice2, Dice3, Dice4, Dice5, Dice6];
const fee = QTA;
const capTokens = Number(CAP / TOK);
const emptyBalances = { native: 0n, wrapped: 0n, tokens: 0n };
const emptySend = { recipient: '', amount: '', mint: null };
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const format = (atoms, unit = QTA) => fmt.format(Number(atoms) / Number(unit));
function exact(value, unit = QTA) {
    const whole = (value / unit).toLocaleString('en-US');
    const fraction = (value % unit).toString().padStart(unit.toString().length - 1, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}
const signedAmount = value => value < 0n ? `−${exact(-value)}` : exact(value);
const inputAmount = (value, unit = QTA) => exact(value, unit).replaceAll(',', '');
const short = value => value ? `${value.slice(0, 5)}…${value.slice(-4)}` : '—';
const routeFromUrl = () => readRoute(location);
const key = value => new PublicKey(value);
const launchSlot = genesis => `quantana:launch:v1:${genesis}`;
const reviewSlot = genesis => `quantana:review:v1:${genesis}`;
const watchlistSlot = genesis => `quantana:watchlist:v1:${genesis}`;
function savedState(storage, slot) {
    try { return JSON.parse(storage.getItem(slot)); }
    catch { return null; }
}
const prettyError = error => {
    const message = error.message ?? String(error);
    if (/InsufficientFundsForRent|insufficient lamports|insufficient funds/i.test(message)) return 'Your wallet balance does not cover this transaction and its fees.';
    if (/Slippage|ExceededSlippage/i.test(message)) return 'The price moved. Refresh the quote and check your limit.';
    return message.split('\n')[0].slice(0, 220);
};

function atoms(text, decimals) {
    const value = String(text).trim().replace(',', '.');
    const match = /^(\d{1,20})(?:\.(\d*))?$/.exec(value);
    if (!match || (match[2]?.length ?? 0) > decimals) throw new Error('Enter a valid amount.');
    const result = BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0'));
    if (result <= 0n) throw new Error('Amount must be greater than zero.');
    if (result > 0xffff_ffff_ffff_ffffn) throw new Error('Amount exceeds the supported range.');
    return result;
}

async function api(path, payload) {
    const response = await fetch(path, payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : {});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
}

function Modal({ title, children, close }) {
    const ref = useRef(null);
    useEffect(() => {
        const dialog = ref.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);
    return <dialog ref={ref} aria-labelledby="modal-title" onCancel={event => { event.preventDefault(); close(); }}>
        <section className="modal-shell"><header><h2 id="modal-title">{title}</h2><button className="icon-btn" type="button" aria-label="Close" onClick={close}><X size={19}/></button></header>{children}</section>
    </dialog>;
}

function Curve({ sold, migrationReserve }) {
    const ref = useRef(null);
    const endPrice = 2 * Number(migrationReserve) / Number(QTA) / capTokens;
    useEffect(() => {
        const canvas = ref.current;
        const draw = () => {
            const { width, height } = canvas.getBoundingClientRect();
            if (!width || !height) return;
            const scale = window.devicePixelRatio || 1;
            canvas.width = width * scale;
            canvas.height = height * scale;
            const ctx = canvas.getContext('2d');
            ctx.scale(scale, scale);
            const inset = width < 400 ? 47 : 54;
            const w = width - inset - 21;
            const top = 27;
            const h = height - top - 31;
            const x = t => inset + w * t;
            const y = t => top + h * (1 - (0.25 / ((1 - t / 2) ** 2) - 0.25) / 0.75);
            ctx.font = '10px ui-monospace, monospace';
            ctx.fillStyle = '#b9aab6';
            ctx.strokeStyle = '#362a35';
            ctx.lineWidth = 1;
            for (let i = 0; i <= 3; i++) {
                const level = top + h * i / 3;
                ctx.beginPath(); ctx.moveTo(inset, level); ctx.lineTo(width - 20, level); ctx.stroke();
                ctx.fillText(priceText.format(endPrice * (1 - i / 4)), 0, level + 3);
            }
            for (let i = 0; i <= 4; i++) {
                const point = x(i / 4);
                ctx.beginPath(); ctx.moveTo(point, top); ctx.lineTo(point, top + h); ctx.stroke();
                ctx.fillText(String(i * capTokens / 4), point - (i ? 10 : 2), height - 9);
            }
            ctx.setLineDash([4, 4]);
            ctx.strokeStyle = '#e7bdd9';
            ctx.beginPath(); ctx.moveTo(x(1), top); ctx.lineTo(x(1), top + h); ctx.stroke();
            ctx.setLineDash([]);
            ctx.textAlign = 'right';
            ctx.fillStyle = '#f0dce8';
            ctx.fillText('Raydium migration ↓', x(1), top - 8);
            ctx.textAlign = 'left';
            const trace = end => { for (let i = 0; i <= 80; i++) { const t = end * i / 80; if (i) ctx.lineTo(x(t), y(t)); else ctx.moveTo(x(t), y(t)); } };
            const gradient = ctx.createLinearGradient(0, 8, 0, height - 21);
            gradient.addColorStop(0, '#e7bdd940'); gradient.addColorStop(1, '#e7bdd900');
            ctx.beginPath(); trace(1); ctx.lineTo(x(1), y(0)); ctx.lineTo(x(0), y(0)); ctx.closePath();
            ctx.fillStyle = gradient; ctx.fill();
            ctx.beginPath(); trace(1); ctx.strokeStyle = '#e7bdd966'; ctx.lineWidth = 2; ctx.stroke();
            const p = Number(sold) / Number(CAP);
            ctx.beginPath(); trace(p); ctx.strokeStyle = '#e7bdd9'; ctx.lineWidth = 2.4; ctx.stroke();
            ctx.setLineDash([3, 5]); ctx.strokeStyle = '#e7bdd966'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x(p), y(p)); ctx.lineTo(x(p), y(0)); ctx.stroke(); ctx.setLineDash([]);
            ctx.beginPath(); ctx.arc(x(p), y(p), 9, 0, Math.PI * 2); ctx.fillStyle = '#e7bdd934'; ctx.fill();
            ctx.beginPath(); ctx.arc(x(p), y(p), 4, 0, Math.PI * 2); ctx.fillStyle = '#e7bdd9'; ctx.fill();
        };
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        draw();
        return () => observer.disconnect();
    }, [sold, endPrice]);
    return <canvas ref={ref} className="chart" role="img" aria-label={`Bonding curve from ${priceText.format(endPrice / 4)} to ${priceText.format(endPrice)} QUANTANA per token. Raydium migration becomes available at ${format(CAP, TOK)} tokens sold and ${format(migrationReserve)} QUANTANA reserved. ${format(sold, TOK)} sold so far.`}/>;
}

function MigrationTrack({ market, sold, percent, migrationReserve }) {
    return <div className="migration-track">
        <div><span>Raydium migration</span><strong>{market.pool ? 'Migrated' : sold === CAP ? 'Ready to migrate' : `${fmt.format(percent)}% filled`}</strong></div>
        <progress aria-label="Raydium migration progress" value={sold.toString()} max={CAP.toString()}/>
        <p>{format(sold, TOK)} / {format(CAP, TOK)} tokens sold <span aria-hidden="true">·</span> {format(BigInt(market.raisedAtoms))} / {format(migrationReserve)} QUANTANA reserved</p>
    </div>;
}

const tradePrice = trade => Number(trade.quoteAtoms) / Number(trade.tokenAtoms) * Number(TOK) / Number(QTA);
const priceText = new Intl.NumberFormat('en-US', { maximumSignificantDigits: 6 });
const tradeTime = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC', timeZoneName: 'short' });

function Prices({ trades }) {
    const ref = useRef(null);
    useEffect(() => {
        const canvas = ref.current;
        const values = trades.map(tradePrice).reverse();
        const min = Math.min(...values);
        const max = Math.max(...values);
        const pad = (max - min) * .15 || max * .06;
        const draw = () => {
            const { width, height } = canvas.getBoundingClientRect();
            if (!width || !height) return;
            const scale = window.devicePixelRatio || 1;
            canvas.width = width * scale;
            canvas.height = height * scale;
            const ctx = canvas.getContext('2d');
            ctx.scale(scale, scale);
            ctx.font = '10px ui-monospace, monospace';
            const inset = Math.min(87, Math.max(61, ctx.measureText(priceText.format(max + pad)).width + 12));
            const low = Math.max(0, min - pad);
            const high = max + pad;
            const bottom = height - 31;
            const x = index => inset + (width - inset - 15) * (values.length > 1 ? index / (values.length - 1) : .5);
            const y = price => 16 + (bottom - 16) * (high - price) / (high - low);
            ctx.fillStyle = '#b9aab6';
            ctx.strokeStyle = '#362a35';
            for (let i = 0; i <= 4; i++) {
                const price = high - (high - low) * i / 4;
                const row = y(price);
                ctx.fillText(priceText.format(price), 0, row + 3);
                ctx.beginPath(); ctx.moveTo(inset, row); ctx.lineTo(width - 10, row); ctx.stroke();
            }
            ctx.fillText('Earlier', inset, height - 8);
            ctx.textAlign = 'right';
            ctx.fillText('Latest', width - 10, height - 8);
            ctx.strokeStyle = '#e7bdd9';
            ctx.lineWidth = 2;
            ctx.beginPath();
            values.forEach((value, index) => {
                if (index) ctx.lineTo(x(index), y(value));
                else ctx.moveTo(x(index), y(value));
            });
            ctx.stroke();
            ctx.fillStyle = '#e7bdd9';
            values.forEach((value, index) => {
                ctx.beginPath(); ctx.arc(x(index), y(value), 3, 0, Math.PI * 2); ctx.fill();
            });
        };
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        draw();
        return () => observer.disconnect();
    }, [trades]);
    return <canvas ref={ref} className="chart" role="img" aria-label={`Execution prices for ${trades.length} trades. Latest price ${priceText.format(tradePrice(trades[0]))} QUANTANA per token.`}/>;
}

function RecentTrades({ history, symbol }) {
    const { rows, error } = history ?? {};
    return <section className="panel recent-trades" aria-labelledby="trades-title">
        <h2 id="trades-title">Recent trades</h2>
        {rows?.length ? <div className="trade-scroll"><table>
            <thead><tr><th>Trader</th><th>Side</th><th>{symbol}</th><th>QUANTANA</th><th>Venue</th><th>Time</th><th>Tx</th></tr></thead>
            <tbody>{rows.map(trade => <tr key={trade.signature}>
                <td title={trade.trader}>{short(trade.trader)}</td><td className={trade.side === 'buy' ? 'positive' : 'negative'}>{trade.side === 'buy' ? 'Buy' : 'Sell'}</td>
                <td title={exact(BigInt(trade.tokenAtoms), TOK)}>{format(BigInt(trade.tokenAtoms), TOK)}</td>
                <td title={exact(BigInt(trade.quoteAtoms))}>{format(BigInt(trade.quoteAtoms))}</td><td>{trade.venue}</td>
                <td>{trade.blockTime ? tradeTime.format(trade.blockTime * 1000) : `Slot ${trade.slot}`}</td>
                <td><button className="icon-btn" type="button" aria-label={`Copy transaction ${short(trade.signature)}`} onClick={() => navigator.clipboard.writeText(trade.signature)}><Copy size={13}/></button></td>
            </tr>)}</tbody>
        </table></div> : <p className="table-empty" role="status">{error ? 'Trade history is temporarily unavailable.' : rows ? 'No confirmed trades in the recent ledger history.' : 'Loading trades…'}</p>}
    </section>;
}

function AccountDialog({ wallet, balances, balanceLoading, onWallet, close, continueToSend }) {
    const [mode, setMode] = useState(storedVault() ? 'unlock' : 'create');
    const [replaceAddress, setReplaceAddress] = useState(null);
    const [selectedAddress, setSelectedAddress] = useState(null);
    const [code, setCode] = useState('');
    const [face, setFace] = useState(4);
    const [saved, setSaved] = useState(false);
    const [copied, setCopied] = useState(false);
    const [remember, setRemember] = useState(true);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const records = localVaults();
    const stored = records[0];
    const selected = records.find(record => record.address === (wallet?.address ?? selectedAddress)) ?? stored;
    const defaultMode = stored ? 'unlock' : 'create';
    const RecoveryDie = diceFaces[face];
    function rollCode() {
        setFace(crypto.getRandomValues(new Uint8Array(1))[0] % diceFaces.length);
        setCode(newRecoveryCode());
    }
    const changeMode = next => {
        setMode(next); setReplaceAddress(null); setCode(''); setSaved(false); setCopied(false); setError('');
    };
    async function submit(event) {
        event.preventDefault();
        if (busy) return;
        const values = new FormData(event.currentTarget);
        const credential = String(values.get('credential') ?? '');
        setBusy(true); setError('');
        try {
            if (mode === 'create' && (!code || !saved)) return;
            const next = mode === 'create' || mode === 'recover' ? await makeVault(code || credential, { replaceAddress, remember })
                : mode === 'file' ? await restoreVault(values.get('backup'), credential, { remember })
                    : await openLocalVault(selected, credential, { replaceAddress: stored?.address, remember });
            setCode('');
            onWallet(next, mode === 'create');
        } catch (err) {
            setError(prettyError(err));
        } finally {
            setBusy(false);
        }
    }
    if (wallet) return <Modal title="Your wallet" close={() => { if (!busy) close(); }}>
        <section className="account-panel">
            <div className="account-balance"><span>Native balance</span><strong>{balanceLoading ? 'Loading…' : <>{format(balances.native)} <small>QUANTANA</small></>}</strong></div>
            <div className="copy-row"><span className="mono">{wallet.address}</span><button className="icon-btn" type="button" aria-label="Copy wallet address" onClick={() => navigator.clipboard.writeText(wallet.address)}><Copy size={17}/></button></div>
            {!balanceLoading && balances.native === 0n && <p className="muted small">Use this address to receive native QUANTANA on the Quantana network.</p>}
            <div className="wallet-actions">
                <button className="secondary" disabled={busy} onClick={() => downloadVault(wallet.address)}><ArrowDownToLine size={16}/>Download backup</button>
                <button className="secondary" disabled={busy} onClick={async () => {
                    setBusy(true); setError('');
                    try { await lockDeviceWallet(); onWallet(null); close(); }
                    catch (err) { setError(prettyError(err)); }
                    finally { setBusy(false); }
                }}><LockKeyhole size={16}/>Lock wallet</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="muted small">{hasRecoveryCode(selected)
                ? 'Your wallet is encrypted on this browser. Use your recovery code to open it on another device.'
                : 'Save your encrypted backup and keep its existing password to open your wallet on another device.'}</p>
            {continueToSend && <button className="secondary" type="button" disabled={busy} onClick={continueToSend}>Continue to send QUANTANA <ArrowRight size={16}/></button>}
        </section>
    </Modal>;
    const credentialLabel = mode === 'file' ? 'Password or recovery code'
        : mode === 'recover' || hasRecoveryCode(selected) ? 'Recovery code' : 'Password';
    return <Modal title={mode === 'create' ? 'Create wallet' : mode === 'unlock' ? 'Unlock wallet' : 'Restore wallet'} close={() => { if (!busy) close(); }}>
        <form className="modal-form" onSubmit={submit}>
            {mode === 'unlock' && (records.length > 1 ? <label>Wallet address
                <select className="mono" value={selected.address} disabled={busy} onChange={event => {
                    setSelectedAddress(event.target.value); setError('');
                }}>{records.map(record => <option key={record.address} value={record.address}>
                    {short(record.address)}
                </option>)}</select>
            </label> : <p className="muted mono">{short(selected?.address)}</p>)}
            {mode === 'create' && replaceAddress && <p className="muted small">This browser keeps your original wallet. Its funds stay at the original address.</p>}
            {mode === 'create' ? code ? <>
                <p className="muted">Save this recovery code. Anyone who has it can access your wallet.</p>
                <div className="wallet-code"><RecoveryDie className="wallet-die" size={23} aria-hidden="true"/>
                    <output className="mono" aria-label="Generated recovery code">{code}</output></div>
                <div className="wallet-actions">
                    <button className="secondary" type="button" disabled={busy} onClick={() => downloadRecoveryCode(code)}><ArrowDownToLine size={16}/> Download code</button>
                    <button className="secondary" type="button" disabled={busy} onClick={async () => {
                        try { await navigator.clipboard.writeText(code); setCopied(true); setError(''); }
                        catch { setError('Clipboard unavailable. Download the code or copy it manually.'); }
                    }}>{copied ? <Check size={16}/> : <Copy size={16}/>} {copied ? 'Copied' : 'Copy code'}</button>
                </div>
                <label className="wallet-saved"><input type="checkbox" checked={saved} disabled={busy} onChange={event => setSaved(event.target.checked)}/>I saved my recovery code</label>
            </> : <p className="muted">Generate a recovery code for your Falcon‑512 wallet. Save it to unlock your wallet on this or another device.</p> : <>
                {mode === 'file' && <label>Backup file<input name="backup" type="file" accept=".json,application/json" required/></label>}
                <label>{credentialLabel}<input key={mode === 'unlock' ? selected?.address : mode} name="credential" type="password" autoComplete={mode === 'unlock' ? 'current-password' : 'off'}
                    spellCheck={false} required placeholder={credentialLabel === 'Recovery code' ? 'QTA1-…' : undefined}/></label>
            </>}
            {(mode !== 'create' || code) && <label className="wallet-saved"><input type="checkbox" checked={remember} disabled={busy}
                onChange={event => setRemember(event.target.checked)}/>Keep unlocked in this browser</label>}
            {error && <p className="error" role="alert">{error}</p>}
            {mode === 'create' && !code ? <button type="button" className="primary" onClick={rollCode}>
                Generate recovery code <Dice5 size={18}/></button>
                : <button type="submit" className="primary" disabled={busy || (mode === 'create' && !saved)}>
                    {busy ? 'Working…' : mode === 'unlock' ? 'Unlock' : mode === 'create' ? 'Create Falcon wallet' : 'Restore'} <ArrowRight size={17}/></button>}
            {mode === 'recover' || mode === 'file' || (mode === 'create' && replaceAddress)
                ? <button type="button" className="text-button" disabled={busy} onClick={() => changeMode(defaultMode)}>Back</button>
                : <div className="wallet-actions">
                    {mode === 'unlock' && stored && <button type="button" className="secondary" disabled={busy} onClick={() => {
                        changeMode('create'); setReplaceAddress(stored.address);
                    }}>Create new wallet</button>}
                    {!stored && <button type="button" className="text-button" disabled={busy} onClick={() => changeMode('recover')}>Restore with recovery code</button>}
                    <button type="button" className="text-button" disabled={busy} onClick={() => changeMode('file')}>Restore from file</button>
                </div>}
        </form>
    </Modal>;
}

function LaunchCoinForm({ board, back, submit, busy, ready, pending, warning, funding, needsFunds, walletAction }) {
    const [image, setImage] = useState(pending?.data.image ?? null);
    const [preparing, setPreparing] = useState(false);
    const [error, setError] = useState('');
    const selection = useRef(0);
    const fileInput = useRef(null);

    async function selectImage(file) {
        if (!file) return;
        const ticket = ++selection.current;
        setImage(null); setPreparing(true); setError('');
        try {
            const prepared = await prepareCoinImage(file);
            if (ticket === selection.current) setImage(prepared);
        } catch (err) {
            if (ticket === selection.current) setError(prettyError(err));
        } finally {
            if (ticket === selection.current) setPreparing(false);
        }
    }

    function removeImage() {
        selection.current += 1;
        fileInput.current.value = '';
        setImage(null); setPreparing(false); setError('');
    }

    return <section className="create-page" aria-labelledby="create-title">
        <a className="bracket" href={board} onClick={back}>Go back</a>
        <h1 id="create-title">Create a coin</h1>
        <form className="modal-form launch-form" onSubmit={event => { if (preparing || error) event.preventDefault(); else submit(event, image); }}>
            <label>Name<input name="name" placeholder="Coin name" minLength={2} maxLength={28} defaultValue={pending?.data.name} required/></label>
            <label>Ticker<input name="symbol" placeholder="Ticker symbol" minLength={2} maxLength={8} defaultValue={pending?.data.symbol} required/></label>
            <label>Description <textarea name="description" placeholder="Tell people what your coin is about" maxLength={DESCRIPTION_LIMIT} defaultValue={pending?.data.description} rows={4}/></label>
            <div className="coin-upload">
                <span className="field-title">Image</span>
                <label className="upload-zone" onDragOver={event => event.preventDefault()} onDrop={event => {
                    event.preventDefault();
                    if (!busy) { fileInput.current.value = ''; selectImage(event.dataTransfer.files[0]); }
                }}>
                    {image ? <img src={image.preview} alt="Coin image preview"/> : <ImagePlus size={24} aria-hidden="true"/>}
                    <span><b>{preparing ? 'Preparing image…' : image ? 'Change image' : 'Upload coin image'}</b><small>PNG, JPEG or WebP · up to 5 MB</small></span>
                    <input ref={fileInput} name="image" type="file" aria-label="Upload coin image" accept="image/png,image/jpeg,image/webp" disabled={busy}
                        onChange={event => selectImage(event.target.files[0])}/>
                </label>
                {(image || error) && <button className="text-button" type="button" onClick={removeImage} disabled={busy}>Remove image</button>}
            </div>
            <details className="launch-options"><summary>Show more options <ChevronDown size={15}/></summary><div>
                {coinLinkFields.map(({ key, label, placeholder }) => <label key={key}>{label}<input type="text" inputMode="url" name={key} placeholder={placeholder} maxLength={200} defaultValue={pending?.data.links[key]}/></label>)}
            </div></details>
            {pending ? <p className="muted small">Resume the saved launch for {short(pending.address)}. Your details and image are saved in this browser.</p> :
                <><div className="launch-cost"><span>Launchpad fee</span><strong>1 QUANTANA</strong></div>
                <p className="muted small">Network fees and account rent also apply.</p></>}
            {(warning || error) && <p className="error" role="alert">{warning || error}</p>}
            {needsFunds && <p className="muted small">Add QUANTANA to cover the launch fee, rent, and network fees.</p>}
            {funding}
            <button type="submit" className="primary" disabled={!ready || busy || preparing || needsFunds || Boolean(error)}>{busy ? 'Submitting…' : walletAction ?? (pending?.signature ? 'Publish coin details' : pending ? 'Resume coin launch' : 'Create coin')} <ArrowRight size={17}/></button>
        </form>
    </section>;
}

function quoteFor(market, pool, side, input, migrationReserve) {
    if (!market || !input || BigInt(market.sold) === CAP && !market.pool) return null;
    try {
        const sold = BigInt(market.sold);
        if (market.pool) {
            if (!pool) return null;
            const amount = atoms(input, side === 'buy' ? 9 : 6);
            const [reserveIn, reserveOut] = side === 'buy' ? [pool.quote, pool.base] : [pool.base, pool.quote];
            const tradeFee = (amount * pool.tradeFeeRate + 999_999n) / 1_000_000n;
            const adjusted = amount - tradeFee;
            const receive = adjusted > 0n && reserveIn > 0n ? adjusted * reserveOut / (reserveIn + adjusted) : 0n;
            if (receive < 2n) throw new Error('This amount is too small to swap.');
            return { amount, pay: amount, get: receive, limit: receive * 99n / 100n, fee: tradeFee, outputUnit: side === 'buy' ? TOK : QTA, inputUnit: side === 'buy' ? QTA : TOK };
        }
        if (side === 'buy') {
            return { ...buyForBudget(sold, atoms(input, 9), fee, migrationReserve), inputUnit: QTA, outputUnit: TOK };
        }
        const amount = atoms(input, 6);
        if (amount > sold) return { amount, error: 'This amount exceeds the available curve inventory.' };
        const payout = reserveAt(sold, migrationReserve) - reserveAt(sold - amount, migrationReserve);
        return { amount, pay: amount, get: payout, limit: payout * 99n / 100n, inputUnit: TOK, outputUnit: QTA };
    } catch (error) {
        return { error: error.message };
    }
}

function App() {
    const [app, setApp] = useState(null);
    const [config, setConfig] = useState(null);
    const links = siteLinks(location, config?.appSubdomains);
    const localBoard = location.hostname === LAUNCHPAD_HOST ? '/' : '/board';
    const [markets, setMarkets] = useState([]);
    const [ready, setReady] = useState(false);
    const [route, setRoute] = useState(routeFromUrl);
    const [wallet, setWallet] = useState(null);
    const messageRegistration = useMessageRegistration(wallet, config?.genesis);
    const [restoringWallet, setRestoringWallet] = useState(true);
    const [walletSnapshot, setWalletSnapshot] = useState(null);
    const [poolSnapshot, setPool] = useState(null);
    const [side, setSide] = useState('buy');
    const [input, setInput] = useState('');
    const [modal, setModal] = useState(null);
    const [walletNext, setWalletNext] = useState(null);
    const [sendDraft, setSendDraft] = useState(emptySend);
    const [portfolio, setPortfolio] = useState(null);
    const [portfolioRefresh, setPortfolioRefresh] = useState(0);
    const [boardControls, setBoardControls] = useState({ search: '', filter: 'all', sort: 'raised' });
    const [watchlist, setWatchlist] = useState([]);
    const [pendingLaunch, setPendingLaunch] = useState(null);
    const [pendingReview, setPendingReview] = useState(null);
    const [review, setReview] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null);
    const [warning, setWarning] = useState('');
    const [historySnapshot, setHistory] = useState(null);
    const [selectedChart, setChartMode] = useState(null);
    const [connectionError, setConnectionError] = useState('');
    const refreshVersion = useRef(0);
    const submitting = useRef(false);

    const active = route.create || route.bridge || route.wallet ? null : route.market;
    const market = markets.find(item => item.curve === active && (!route.dex || item.pool));
    const snapshot = wallet && walletSnapshot?.wallet === wallet.address ? walletSnapshot : null;
    const currentPortfolio = wallet && portfolio?.address === wallet.address ? portfolio : null;
    const sendAsset = currentPortfolio?.assets?.find(asset => asset.mint === sendDraft.mint);
    const sendSymbol = sendAsset ? assetLabel(sendAsset).symbol : sendDraft.mint ? 'tokens' : 'QUANTANA';
    const sendBalance = sendDraft.mint ? sendAsset?.spendable : snapshot?.balances.native;
    const sendUnit = sendAsset ? 10n ** BigInt(sendAsset.decimals) : QTA;
    const balanceReady = Boolean(snapshot && (!market || snapshot.mint === market.mint));
    const balances = snapshot ? { ...snapshot.balances, tokens: balanceReady ? snapshot.balances.tokens : 0n } : emptyBalances;
    const historyData = historySnapshot?.curve === active ? historySnapshot : null;
    const pool = poolSnapshot?.mint === market?.mint ? poolSnapshot?.data : null;
    const chartMode = selectedChart ?? (market?.pool ? 'price' : 'curve');
    const label = identity(market);
    const sold = BigInt(market?.sold ?? 0n);
    const migrationReserve = BigInt(market?.migrationTargetAtoms ?? LEGACY_MIGRATION_QUOTE);
    const percent = Number(sold * 1000n / CAP) / 10;
    const quote = quoteFor(market, pool, side, input, migrationReserve);
    const dexFee = config?.validatorRewards ? fee : 0n;
    const nativeRequired = quote && !quote.error ? market.pool
        ? dexFee + (side === 'buy' ? quote.pay : 0n)
        : fee + (side === 'buy' ? quote.limit : 0n) : 0n;
    const holdingError = wallet && balanceReady && side === 'sell' && quote?.amount > balances.tokens
        ? `Your wallet holds only ${exact(balances.tokens, TOK)} ${label.symbol}.` : '';
    const needsTradeFunds = wallet && balanceReady && quote && !quote.error && balances.native <= nativeRequired;
    const tradeError = holdingError || quote?.error || (needsTradeFunds &&
        (nativeRequired ? `You need more than ${exact(nativeRequired)} QUANTANA to cover this trade and its network fees.`
            : 'Add QUANTANA to pay the network fee.'));
    const display = `${label.symbol} / QUANTANA`;
    const receiveUnit = side === 'buy' ? label.symbol : market?.pool ? 'wQUANTANA' : 'QUANTANA';
    const sellLimit = market?.pool || balances.tokens <= sold ? balances.tokens : sold;
    const validQuote = quote && !quote.error ? quote : null;
    const entry = storedVault();
    const walletTitle = !entry ? 'Create wallet' : !wallet ? 'Open wallet' : !snapshot ? 'Wallet' : `${format(balances.native)} QUANTANA`;
    const amountUnit = side === 'buy' ? 'QUANTANA' : label.symbol;
    const curveComplete = Boolean(market && sold === CAP && !market.pool);
    const migrationError = curveComplete && wallet && balanceReady && balances.native <= fee + MIGRATION_RENT_BUDGET
        ? 'You need more than 1.1 QUANTANA to cover graduation fees, rent, and the network fee.' : '';

    async function refresh(nextApp = app, nextWallet = wallet, nextMarket = market) {
        if (!nextApp) return;
        const version = ++refreshVersion.current;
        const [rows, labels] = await Promise.all([nextApp.markets(), api('/api/labels')]);
        if (version !== refreshVersion.current) return;
        const ordered = rows.map(row => ({ ...row, label: labels[row.curve] })).sort((a, b) => Number(Boolean(a.pool)) - Number(Boolean(b.pool)) || a.mint.localeCompare(b.mint));
        setMarkets(ordered); setReady(true);
        const target = ordered.find(row => row.curve === nextMarket?.curve);
        const [balanceData, poolData] = await Promise.all([
            nextWallet ? nextApp.walletBalances(key(nextWallet.address), target ? key(target.mint) : undefined) : null,
            target?.pool ? nextApp.poolBalances(key(target.mint)) : null,
        ]);
        if (version !== refreshVersion.current) return;
        setWalletSnapshot(balanceData ? { wallet: nextWallet.address, mint: target?.mint, balances: balanceData } : null);
        setPool(poolData ? { mint: target.mint, data: poolData } : null);
        setConnectionError('');
    }

    useEffect(() => {
        let current = 0;
        const restore = async () => {
            const attempt = ++current;
            const next = await restoreDeviceWallet();
            if (attempt === current) {
                setWallet(next);
                setRestoringWallet(false);
            }
        };
        const sync = event => {
            if (event.key !== deviceWalletSlot && event.key !== null) return;
            setWallet(null);
            setReview(null);
            setRestoringWallet(true);
            void restore();
        };
        void restore();
        window.addEventListener('storage', sync);
        return () => { current++; window.removeEventListener('storage', sync); };
    }, []);

    useEffect(() => {
        let cancelled = false;
        let timer;
        const connect = async () => {
            try {
                const settings = await api('/api/config');
                const client = await connectLaunchpad(settings, `${location.origin}/rpc`);
                if (!cancelled) {
                    const savedWatchlist = savedState(localStorage, watchlistSlot(settings.genesis));
                    if (Array.isArray(savedWatchlist)) setWatchlist(savedWatchlist);
                    setPendingLaunch(savedState(localStorage, launchSlot(settings.genesis)));
                    const saved = savedState(sessionStorage, reviewSlot(settings.genesis));
                    try {
                        if (saved?.prepared?.wire) {
                            saved.prepared.wire = Uint8Array.from(atob(saved.prepared.wire), char => char.charCodeAt(0));
                            setPendingReview(saved);
                        }
                    } catch { setPendingReview(null); }
                    setConfig(settings); setApp(client); setConnectionError('');
                }
            } catch {
                if (!cancelled) {
                    setConnectionError('Waiting for Quantana. Reconnecting automatically…');
                    timer = setTimeout(connect, 2000);
                }
            }
        };
        connect();
        return () => { cancelled = true; clearTimeout(timer); };
    }, []);

    useEffect(() => {
        if (!app) return;
        const update = () => refreshWalletData();
        update();
        const timer = setInterval(update, 8000);
        return () => clearInterval(timer);
    }, [app, wallet, market?.curve]);

    useEffect(() => {
        if (!route.wallet || !wallet) return;
        const address = wallet.address;
        const reader = walletReader(location.origin);
        let cancelled = false;
        let loading = false;
        async function update() {
            if (loading) return;
            loading = true;
            const [assets, activity] = await Promise.allSettled([readAssets(reader, address), readWalletActivity(reader, address)]);
            if (!cancelled) setPortfolio({ address, assets: assets.status === 'fulfilled' ? assets.value : null,
                activity: activity.status === 'fulfilled' ? activity.value : null });
            loading = false;
        }
        void update();
        const timer = setInterval(update, 15_000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [route.wallet, wallet?.address, portfolioRefresh, message?.signature]);

    function refreshWalletData() {
        return refresh().catch(() => {
            setConnectionError('Market and wallet data could not refresh. Retrying automatically…');
        });
    }

    useEffect(() => {
        const onNavigate = () => {
            setRoute(routeFromUrl());
            setInput(''); setSide('buy'); setPool(null); setChartMode(null); setWarning('');
        };
        window.addEventListener('popstate', onNavigate);
        return () => window.removeEventListener('popstate', onNavigate);
    }, []);

    useEffect(() => {
        if (!market) return;
        const curve = market.curve;
        let cancelled = false;
        const update = async () => {
            try {
                const rows = await api(`/api/trades?coin=${curve}`);
                if (!cancelled) setHistory({ curve, rows });
            } catch {
                if (!cancelled) setHistory({ curve, error: true });
            }
        };
        update();
        const timer = setInterval(update, 8000);
        return () => { cancelled = true; clearInterval(timer); };
    }, [market?.curve, market?.pool, message?.signature]);

    function navigate(path) {
        if (path === location.pathname + location.search) return;
        history.pushState(null, '', path);
        setRoute(routeFromUrl());
        setInput(''); setSide('buy'); setPool(null); setChartMode(null); setWarning('');
        window.scrollTo(0, 0);
    }

    function setMarket(row) {
        navigate(`/?market=${row.curve}`);
    }

    function assetLabel(asset) {
        if (asset.wrapped) return { name: 'Wrapped QUANTANA', symbol: 'wQUANTANA' };
        const coin = markets.find(market => market.mint === asset.mint);
        return coin ? { ...identity(coin), coin } : { name: 'Token', symbol: short(asset.mint) };
    }

    function toggleWatch(mint) {
        const next = watchlist.includes(mint) ? watchlist.filter(item => item !== mint) : [...watchlist, mint];
        setWatchlist(next);
        try { localStorage.setItem(watchlistSlot(config.genesis), JSON.stringify(next)); }
        catch { /* The watchlist still works for this page session. */ }
    }

    function follow(event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        const target = new URL(event.currentTarget.href);
        if (!busy && target.origin !== location.origin) return;
        event.preventDefault();
        if (!busy) navigate(target.pathname + target.search);
    }

    function done(signature, title) {
        setMessage({ signature, title });
    }

    function openWallet() {
        if (restoringWallet || !config) return;
        setWalletNext(null);
        setModal('wallet');
    }

    function openSend() {
        if (sendDraft.mint) setSendDraft(emptySend);
        if (requireWallet('send')) { setWarning(''); setModal('send'); }
    }

    function sendToken(asset) {
        setSendDraft({ ...emptySend, mint: asset.mint });
        setWarning('');
        setModal('send');
    }

    function openUnwrap() {
        if (pendingReview) { showPending(); return; }
        if (!requireWallet()) return;
        setReview({ title: 'Unwrap to native QUANTANA', rows: [['Amount', `${exact(balances.wrapped)} wQUANTANA`]], instructions: [app.unwrapIx(key(wallet.address))] });
    }

    function requireWallet(next = null) {
        if (restoringWallet) return false;
        if (!wallet) { setWalletNext(next); setModal('wallet'); return false; }
        return true;
    }

    function savePendingReview(next) {
        setPendingReview(next);
        const slot = reviewSlot(config.genesis);
        try {
            if (next) {
                const { wire, ...rest } = next.prepared;
                const data = { ...next, instructions: undefined, prepared: { ...rest, wire: btoa(String.fromCharCode(...wire)) } };
                sessionStorage.setItem(slot, JSON.stringify(data));
            } else {
                sessionStorage.removeItem(slot);
            }
        } catch { /* The signed transaction remains available in this tab's memory. */ }
    }

    function showPending() {
        setReview(pendingReview);
    }

    function startReview(event) {
        event.preventDefault();
        if (pendingReview) { showPending(); return; }
        if (!requireWallet('trade') || !quote || tradeError || !market || !balanceReady) return;
        const { amount, limit } = quote;
        const user = key(wallet.address);
        const curve = key(market.curve);
        const instructions = market.pool ? app.swapIxs(user, key(market.mint), side, amount, limit, curve) : app.tradeIxs(user, curve, side, amount, limit);
        const inName = side === 'buy' ? 'QUANTANA' : label.symbol;
        const outName = receiveUnit;
        setReview({ title: side === 'buy' ? 'Review purchase' : 'Review sale', instructions,
            rows: [['Market', display], ['You pay', `${exact(quote.pay, quote.inputUnit)} ${inName}`],
                ['Estimated receive', `${exact(quote.get, quote.outputUnit)} ${outName}`],
                [side === 'buy' && !market.pool ? 'Maximum price' : 'Minimum received', `${exact(quote.limit, side === 'buy' && !market.pool ? QTA : quote.outputUnit)} ${side === 'buy' && !market.pool ? 'QUANTANA' : outName}`],
                ...(market.pool ? [['Pool fee', `${exact(quote.fee, quote.inputUnit)} ${inName}`],
                    ...(dexFee ? [['DEX fee', `${exact(dexFee)} QUANTANA`]] : [])]
                    : [['Launchpad fee', '1 QUANTANA'],
                    [side === 'buy' ? 'Maximum total before network fees' : 'Estimated after launchpad fee',
                        `${side === 'buy' ? exact(quote.limit + fee) : signedAmount(quote.get - fee)} QUANTANA`]])] });
    }

    async function submitReview() {
        if (!review || (!wallet && !review.prepared) || submitting.current) return;
        submitting.current = true;
        setBusy(true); setWarning('');
        let prepared = review.prepared;
        try {
            prepared ??= await app.prepare(wallet, review.instructions);
            savePendingReview({ ...review, prepared });
            const signature = await app.submit(prepared, Boolean(review.prepared));
            done(signature, review.success ?? 'Transaction confirmed');
            if (review.transfer) setSendDraft(emptySend);
            savePendingReview(null);
            setReview(null); setInput('');
            refreshWalletData();
        } catch (err) {
            const pending = prepared && !err.mayResign;
            if (!pending) savePendingReview(null);
            setReview(prev => ({ ...prev, prepared: pending ? prepared : null,
                error: pending ? 'Confirmation is pending. Check the same transaction before sending again.' : prettyError(err),
                finished: !pending && !prev.instructions }));
        } finally { submitting.current = false; setBusy(false); }
    }

    async function createMarket(event, image) {
        event.preventDefault();
        if (!app || busy || !requireWallet('launch')) return;
        const values = new FormData(event.currentTarget);
        const name = String(values.get('name')).trim();
        const symbol = String(values.get('symbol')).trim().toUpperCase();
        const description = String(values.get('description')).trim().replace(/\r\n/g, '\n');
        if (!/^[a-zA-Z0-9 ._-]{2,28}$/.test(name) || !/^[A-Z0-9]{2,8}$/.test(symbol)) {
            setWarning('Check the name and ticker.'); return;
        }
        setBusy(true); setWarning('');
        let draft = pendingLaunch;
        const saveDraft = value => {
            localStorage.setItem(launchSlot(config.genesis), JSON.stringify(value));
            setPendingLaunch(value);
        };
        try {
            const links = coinLinks(Object.fromEntries(coinLinkFields.map(({ key }) => [key, String(values.get(key)).trim()])));
            if (draft && draft.owner !== wallet.address) throw new Error('Open the Falcon wallet that started this launch.');
            const nonce = draft ? BigInt(draft.nonce) : crypto.getRandomValues(new BigUint64Array(1))[0];
            const { curve, instruction } = app.launchIx(key(wallet.address), nonce);
            if (draft && draft.address !== curve.toBase58()) throw new Error('The saved launch address does not match.');
            draft = { ...draft, nonce: nonce.toString(), address: curve.toBase58(), owner: wallet.address,
                data: { name, symbol, description, links, image } };
            saveDraft(draft);
            const launched = pendingLaunch ? await app.status(curve).catch(error => {
                if (error.message !== 'Invalid curve account') throw error;
                return null;
            }) : null;
            if (!launched) {
                const signature = await app.send(wallet, [instruction]);
                draft = { ...draft, signature };
                saveDraft(draft);
                done(signature, 'Coin launched');
            }
            const upload = image && { hash: image.hash, type: image.type, data: image.data };
            const fields = labelScope(config.genesis, draft.address, name, symbol, description, upload?.hash ?? '', links);
            await api('/api/labels', { curve: draft.address, name, symbol, description, image: upload, links, ...authorize(wallet, fields) });
            localStorage.removeItem(launchSlot(config.genesis));
            setPendingLaunch(null); setInput(''); setModal(null);
            setMarket({ curve: draft.address });
            refresh(app, wallet, { curve: draft.address }).catch(() => setConnectionError('Coin published. Waiting for market data to refresh…'));
        } catch (err) {
            setWarning(draft?.signature ? `Coin launched. ${prettyError(err)}` : prettyError(err));
        } finally { setBusy(false); }
    }

    async function transfer(event) {
        event.preventDefault();
        if (busy) return;
        if (pendingReview) { setModal(null); showPending(); return; }
        const data = new FormData(event.currentTarget);
        setBusy(true);
        try {
            if (sendDraft.mint && !sendAsset) throw new Error('Refresh your token balance and try again.');
            const amount = atoms(data.get('amount'), sendAsset?.decimals ?? 9);
            let recipient;
            try { recipient = key(String(data.get('recipient')).trim()); }
            catch { throw new Error('Enter a valid Quantana recipient address.'); }
            if (recipient.toBase58() === wallet.address || recipient.equals(PublicKey.default)) throw new Error('Enter a different recipient address.');
            if (!snapshot) throw new Error('Wait for your wallet balance to load.');
            if ((sendAsset ? 0n : amount) >= balances.native) throw new Error('Leave enough QUANTANA to pay the network fee.');
            const owner = key(wallet.address);
            let instructions;
            if (sendAsset) {
                const account = await app.chain.getAccountInfo(recipient);
                if (account && (!account.owner.equals(SystemProgram.programId) || account.data.length || account.executable)) {
                    throw new Error('Enter the recipient wallet address on Quantana.');
                }
                instructions = tokenTransfer(sendAsset, owner, recipient, amount);
            } else {
                instructions = [SystemProgram.transfer({ fromPubkey: owner, toPubkey: recipient, lamports: amount })];
            }
            setWarning('');
            setModal(null);
            const rows = [['Recipient', recipient.toBase58()], ['Amount', `${exact(amount, sendUnit)} ${sendSymbol}`]];
            if (sendAsset) rows.push(['Mint', sendAsset.mint]);
            setReview({ title: 'Review transfer', transfer: true, draft: sendDraft, rows, instructions,
                tokenExtensions: Boolean(sendAsset && isToken2022(sendAsset)) });
        } catch (err) { setWarning(prettyError(err)); }
        finally { setBusy(false); }
    }

    const needsLaunchFunds = Boolean(wallet && balanceReady && !pendingLaunch && balances.native <= fee);
    const funding = wallet && balanceReady && <button className="secondary receive-funds" type="button"
        disabled={busy} onClick={openWallet}>Receive QUANTANA <ArrowDownToLine size={16}/></button>;

    return <>
        <header className={`topbar${route.home ? ' topbar-home' : ''}`}><div className="topbar-inner">
            <a className="brand" href={links.home} onClick={follow} aria-label="Quantana home">
                <img className="brand-icon" src={quantanaLogo} width="36" height="36" alt=""/>Quantana
            </a>
            <nav aria-label="Main navigation">
                <a aria-current={route.home ? 'page' : undefined} href={links.home} onClick={follow}>Network</a>
                <a href={links.explorer}>Explorer</a>
                <a aria-current={!route.home && !route.bridge && !route.wallet && !route.dex ? 'page' : undefined} href={links.launchpad} onClick={follow}>Launchpad</a>
                <a aria-current={route.dex ? 'page' : undefined} href={links.dex} onClick={follow}>DEX</a>
                <a aria-current={route.bridge ? 'page' : undefined} href={links.bridge} onClick={follow}>Bridge</a>
                {route.home && <a className="github-link" href="https://github.com/QUANTANA-SVM/quantana"
                    target="_blank" rel="noopener noreferrer" aria-label="GitHub" title="GitHub"><span>GitHub</span><CodeXml size={16} aria-hidden="true"/></a>}
                {route.home && <a className="x-link" href="https://x.com/quantanatech?s=11" target="_blank" rel="noopener noreferrer" aria-label="Quantana on X">
                    <svg width="18" height="18" viewBox="0 0 1200 1227" aria-hidden="true">
                        <path fill="white" d="M714.163 519.284L1160.89 0H1055.03L667.137 450.887L357.328 0H0L468.492 681.821L0 1226.37H105.866L515.491 750.218L842.672 1226.37H1200L714.137 519.284H714.163ZM569.165 687.828L521.697 619.934L144.011 79.6944H306.615L611.412 515.685L658.88 583.579L1055.08 1150.3H892.476L569.165 687.854V687.828Z"/>
                    </svg>
                </a>}
                <a aria-current={route.wallet ? 'page' : undefined} href={links.wallet} onClick={follow}>Wallet</a>
            </nav>
            <div className="top-actions"><button type="button" className="wallet-button" disabled={!config || restoringWallet} onClick={openWallet}><WalletIcon size={15}/>{walletTitle}</button></div>
        </div></header>
        <main className={route.home ? 'network-page' : 'wrap'}>
            {route.home && <NetworkLanding links={links} follow={follow} validatorRewards={config?.validatorRewards}
                openWallet={openWallet} walletReady={Boolean(config && !restoringWallet)} wallet={wallet}/>}
            {!route.home && <>
            {connectionError && <p className="alert-bar" role="status">{connectionError}</p>}
            {pendingReview && !review && <div className="alert-bar" role="status"><span>Transaction awaiting confirmation</span>
                <button type="button" className="text-button" onClick={showPending}>Check pending transaction</button></div>}
            {warning && !modal && !route.create && <div className="alert-bar" role="alert">{warning}<button className="icon-btn" aria-label="Dismiss message" onClick={() => setWarning('')}><X size={16}/></button></div>}
            {route.wallet ? <WalletPage wallet={wallet} balanceReady={balanceReady} balance={balances.native} wrapped={balances.wrapped}
                rpc={app?.rpc} genesis={config?.genesis} messageRegistration={messageRegistration}
                portfolio={currentPortfolio} assetLabel={assetLabel} exact={exact} ready={Boolean(config && !restoringWallet)}
                links={links} follow={follow} openWallet={openWallet} send={openSend} sendToken={sendToken} unwrap={openUnwrap}
                refresh={() => { setPortfolioRefresh(value => value + 1); refreshWalletData(); }}/>
                : route.bridge ? config ? <Bridge app={app} api={api} atoms={atoms} balance={balances.native} genesis={config.genesis} wallet={wallet}
                openWallet={() => requireWallet()} refreshWallet={refreshWalletData} prettyError={prettyError}/>
                : <div className="empty"><h1>Bridge</h1><p>Connecting to Quantana…</p></div>
                : route.create ? <LaunchCoinForm key={pendingLaunch?.address ?? 'new'} board={localBoard} back={follow} busy={busy}
                    ready={Boolean(app && !restoringWallet)} pending={pendingLaunch} warning={warning} submit={createMarket}
                    walletAction={!wallet ? walletTitle : null}
                    needsFunds={needsLaunchFunds} funding={needsLaunchFunds && funding}/>
                : !active && route.dex ? <DexPage markets={markets} ready={ready} links={links} follow={follow}/>
                : !active ? <Board coins={markets} open={setMarket} ready={ready} create={follow} controls={boardControls} onControls={setBoardControls}
                    watchlist={watchlist} wallet={wallet} walletReady={Boolean(config && !restoringWallet)} openWallet={() => requireWallet('launches')}/>
                : <>
            <div className="coin-breadcrumb"><a className="bracket" href={route.dex ? links.dex : localBoard} onClick={follow}>{route.dex ? 'All pools' : 'Go back'}</a>{market && <span>{display}</span>}</div>
            {market ? <div className="desk">
                <section className="panel market-panel" aria-label="Selected coin">
                    <div className="market-head">
                        <div className="market-identity"><TokenMark market={market} size="large"/><div><h1>{label.name} <span>({label.symbol})</span></h1>
                            <span className="market-address mono" title={market.mint}><a aria-label="Open mint in Explorer" href={`${links.explorer}/address/${market.mint}`}>{short(market.mint)} <ArrowUpRight size={11}/></a>
                            <button className="icon-btn" type="button" aria-label="Copy mint address" onClick={() => navigator.clipboard.writeText(market.mint)}><Copy size={13}/></button>
                            <button className="icon-btn watch-coin" type="button" aria-label="Save to watchlist" aria-pressed={watchlist.includes(market.mint)}
                                title={watchlist.includes(market.mint) ? 'Remove from watchlist' : 'Save to watchlist'} onClick={() => toggleWatch(market.mint)}><Bookmark size={15}/></button></span></div></div>
                        <span className={`stage ${market.pool ? 'graduated' : ''}`}><i/>{stage(market)}</span>
                    </div>
                    <div className="chart-caption"><div className="chart-options" aria-label="Chart view">
                        <button type="button" aria-pressed={chartMode === 'price'} onClick={() => setChartMode('price')}>Trade price</button>
                        <button type="button" aria-pressed={chartMode === 'curve'} onClick={() => setChartMode('curve')}>Bonding curve</button>
                    </div><span className="mono">QUANTANA / token</span></div>
                    {chartMode === 'curve' ? <Curve sold={sold} migrationReserve={migrationReserve}/> : historyData?.rows?.length ? <Prices trades={historyData.rows}/> :
                        <div className="chart chart-empty"><Activity size={21}/><p>{historyData?.error ? 'Trade prices are temporarily unavailable.' : historyData?.rows ? 'The first trade will set the price here.' : 'Loading trade prices…'}</p></div>}
                    <MigrationTrack market={market} sold={sold} percent={percent} migrationReserve={migrationReserve}/>
                </section>
                <section className="panel order-panel" aria-label="Trade">
                    <form onSubmit={startReview}>
                        {curveComplete ? <div className="migration-ready">
                            <h2>Ready to migrate</h2><p>The bonding curve is full. Migration opens trading on Raydium using the curve reserve.</p>
                        </div> : <>
                            <div className="order-tabs" aria-label="Trade direction"><button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setInput(''); }}>Buy</button><button type="button" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setInput(''); }}>Sell</button></div>
                            <div className="trade-balance"><span>{market.pool ? 'Raydium pool' : 'Bonding curve'}</span>
                                {wallet && <span>{balanceReady ? `Available: ${format(side === 'buy' ? balances.native : balances.tokens, side === 'buy' ? QTA : TOK)} ${amountUnit}` : 'Checking balance…'}</span>}</div>
                            <label className="amount-box"><span>{side === 'buy' ? market.pool ? 'You pay' : 'Max spend (includes 1 QUANTANA fee)' : 'You sell'}</span>
                                <strong><input aria-label="Trade amount" placeholder="0.00" value={input} inputMode="decimal" onChange={event => setInput(event.target.value)} disabled={busy}/><span>{amountUnit}</span></strong></label>
                            <div className="amount-presets" aria-label="Quick amounts">
                                {side === 'sell' && balanceReady && sellLimit > 0n
                                    ? [25n, 50n, 100n].map(part => <button key={part} type="button" disabled={busy || sellLimit * part / 100n === 0n}
                                        onClick={() => setInput(inputAmount(sellLimit * part / 100n, TOK))}>{part === 100n ? 'Max' : `${part}%`}</button>)
                                    : (side === 'sell' ? ['1', '5', '10'] : market.pool ? ['0.1', '0.5', '1'] : ['1.1', '2', '5']).map(amount =>
                                        <button key={amount} type="button" disabled={busy} onClick={() => setInput(amount)}>{amount} {amountUnit}</button>)}
                                {side === 'buy' && !market.pool && <button type="button" disabled={busy} title="Set the budget to buy all remaining curve tokens"
                                    onClick={() => setInput(inputAmount(budgetToFinishCurve(sold, fee, migrationReserve)))}>Remaining</button>}
                            </div>
                            <div className="quote-lines">
                                <div><span>Estimated receive</span><b>{validQuote ? `${exact(validQuote.get, validQuote.outputUnit)} ${receiveUnit}` : '—'}</b></div>
                                <div><span>{market.pool ? 'Raydium fee' : 'Launchpad fee'}</span><b>{market.pool ? pool ? `${fmt.format(Number(pool.tradeFeeRate) / 10_000)}%` : '—' : '1 QUANTANA'}</b></div>
                                {!market.pool && <div><span>{side === 'buy' ? 'Estimated total' : 'Estimated after fee'}</span><b className={side === 'sell' && validQuote?.get < fee ? 'negative' : undefined}>{validQuote
                                    ? `${side === 'buy' ? exact(validQuote.pay + fee) : signedAmount(validQuote.get - fee)} QUANTANA` : '—'}</b></div>}
                            </div>
                            {tradeError && <div className="error small" role="status">{tradeError}</div>}
                            {validQuote && !tradeError && <p className="muted small">Network fee and any account rent are separate.</p>}
                        </>}
                        {migrationError && <div className="error small" role="status">{migrationError}</div>}
                        {(needsTradeFunds || migrationError || balances.native === 0n) && funding}
                        {curveComplete ? <button className="primary order-submit" type="button" disabled={busy || Boolean(wallet && (!balanceReady || migrationError))} onClick={() => {
                            if (pendingReview) { showPending(); return; }
                            if (requireWallet('trade')) setReview({ title: 'Graduate to Raydium', rows: [['Market', display], ['Starting liquidity', `500 tokens + ${format(migrationReserve)} QUANTANA`],
                                ['Launchpad fee', '1 QUANTANA'], ['Account rent budget', `${exact(MIGRATION_RENT_BUDGET)} QUANTANA`]], instructions: app.migrateIxs(key(wallet.address), key(market.curve)) });
                        }}>Migrate to Raydium <ArrowUpRight size={17}/></button> : <button className={`primary order-submit ${side === 'sell' ? 'sell' : ''}`} type={wallet ? 'submit' : 'button'} disabled={busy || restoringWallet || Boolean(wallet && (!quote || tradeError || !balanceReady))} onClick={wallet ? undefined : () => requireWallet('trade')}>{wallet ? 'Review trade' : walletTitle}<ArrowRight size={17}/></button>}
                    </form>
                    {wallet && balances.wrapped > 0n ? <button className="text-button unwrap" onClick={openUnwrap}>Unwrap {format(balances.wrapped)} wQUANTANA <ArrowUpRight size={14}/></button> : <div className="signer-note"><ShieldCheck size={15}/> Falcon‑512 · signed in the browser</div>}
                </section>
                <section className="panel coin-info" aria-label="Coin information">
                    <div className="coin-info-banner"><TokenMark market={market} size="info-mark"/><div><h2>{label.name}</h2><p className="mono">{label.symbol}</p><p className="card-creator" title={market.creator}>Created by {short(market.creator)}</p></div></div>
                    {label.description && <p className="coin-description">{label.description}</p>}
                    {label.links && <div className="coin-links">{coinLinkFields.filter(({ key }) => label.links[key]).map(({ key, label: title }) =>
                        <a key={key} href={label.links[key]} target="_blank" rel="noopener noreferrer">{title} <ArrowUpRight size={12}/></a>)}</div>}
                    <div className="detail-progress"><span>Bonding curve progress</span><strong>{fmt.format(percent)}%</strong></div>
                    <progress className="progress-track" aria-label="Bonding curve progress" value={percent} max={100}/>
                    <dl className="review-rows market-metrics"><div><dt>Sold on curve</dt><dd>{format(sold, TOK)} / {format(CAP, TOK)}</dd></div><div><dt>Raised</dt><dd>{format(BigInt(market.raisedAtoms))} QUANTANA</dd></div><div><dt>{market.pool ? 'Pool reserve' : 'Until Raydium'}</dt><dd>{market.pool ? pool ? `${format(pool.quote)} QUANTANA` : '—' : `${format(migrationReserve - BigInt(market.raisedAtoms))} QUANTANA`}</dd></div></dl>
                </section>
                <RecentTrades history={historyData} symbol={label.symbol}/>
            </div> : <section className="panel empty"><Activity size={25}/><h1>{ready ? 'Coin not found' : 'Loading coin'}</h1><p>{ready ? 'Choose a coin from the board.' : 'Reading live market data.'}</p></section>}
            </>}
            <footer><span><CircleHelp size={15}/> Quantana Mainnet</span><span className="mono">{config ? `Genesis ${short(config.genesis)}` : 'Quantana'}</span></footer>
            </>}
        </main>
        {modal === 'wallet' && config && <AccountDialog wallet={wallet} balances={balances} balanceLoading={Boolean(wallet && !snapshot)}
            onWallet={(next, created) => {
                setWallet(next);
                if (!next) setReview(null);
                if (next && !created && walletNext === 'send') { setModal('send'); setWalletNext(null); }
                if (next && walletNext && walletNext !== 'send') { setModal(null); setWalletNext(null); }
            }} close={() => { setModal(null); setWalletNext(null); }}
            continueToSend={walletNext === 'send' ? () => { setWalletNext(null); setModal('send'); } : null}/>}
        {modal === 'send' && wallet && <Modal title={`Send ${sendSymbol}`} close={() => { if (!busy) { setModal(null); setWarning(''); } }}>
            <form className="modal-form" onSubmit={transfer}>
                <label>Recipient address<input name="recipient" value={sendDraft.recipient} onChange={event => setSendDraft({ ...sendDraft, recipient: event.target.value })} required autoComplete="off" placeholder="Quantana address"/></label>
                <label>Amount {sendSymbol}<input name="amount" value={sendDraft.amount} onChange={event => setSendDraft({ ...sendDraft, amount: event.target.value })} inputMode="decimal" required placeholder="0.00"/></label>
                <p className="muted small">Available: {sendBalance === undefined ? 'checking balance…' : `${exact(sendBalance, sendUnit)} ${sendSymbol}`}</p>
                {warning && <p className="error" role="alert">{warning}</p>}
                <button className="primary" type="submit" disabled={!snapshot || sendBalance === undefined || busy}>{busy ? 'Checking recipient…' : 'Review transfer'} <ArrowRight size={17}/></button>
            </form>
        </Modal>}
        {review && <Modal key={review.title} title={review.title} close={() => {
            if (busy) return;
            if (review.transfer && !review.prepared && wallet) {
                if (review.draft) setSendDraft(review.draft);
                setModal('send');
            }
            setReview(null);
        }}><div className="modal-form">
            <dl className="review-rows">{review.rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl>
            <p className="muted small">Network fees apply. New accounts may also require a rent deposit.</p>
            {review.tokenExtensions && <p className="muted small">Token-2022 extensions may change how many tokens the recipient receives.</p>}
            {review.error && <p className="error" role="alert">{review.error}</p>}
            {!review.finished && <button className="primary" disabled={busy} onClick={submitReview}>{busy ? 'Confirming…' : review.prepared ? 'Check transaction' : 'Sign with Falcon‑512'} <ArrowRight size={17}/></button>}
            {review.transfer && !review.prepared && <button className="text-button" type="button" disabled={busy} onClick={() => {
                if (review.draft) setSendDraft(review.draft);
                setReview(null);
                if (wallet) setModal('send');
                else requireWallet('send');
            }}>Edit transfer</button>}
        </div></Modal>}
        {message && <aside className="toast" role="status"><Check size={18}/><div><b>{message.title}</b><button title={message.signature} className="text-button" onClick={() => navigator.clipboard.writeText(message.signature)}>{short(message.signature)} <Copy size={12}/></button></div><button className="icon-btn" aria-label="Dismiss notification" onClick={() => setMessage(null)}><X size={16}/></button></aside>}
    </>;
}

createRoot(document.getElementById('root')).render(<App/>);
