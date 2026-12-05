import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, ArrowRight, ArrowUpRight, Check, ChevronDown, CircleHelp,
    Copy, Crosshair, ImagePlus, LockKeyhole, ShieldCheck, Wallet as WalletIcon, X } from 'lucide-react';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { CAP, QTA, connectLaunchpad, reserveAt } from '../launchpad-client.mjs';
import { authorize, faucetScope, labelScope } from './proofs.mjs';
import { Board, identity, stage, TokenMark } from './board.jsx';
import { Bridge } from './bridge.jsx';
import { DESCRIPTION_LIMIT } from './coin-media.mjs';
import { coinLinkFields, coinLinks } from './coin-links.mjs';
import { prepareCoinImage } from './image-upload.mjs';
import { downloadVault, makeVault, restoreVault, storedVault, unlockVault } from './vault.mjs';
import '@fontsource-variable/manrope';
import './app.css';

const TOK = 1_000_000n;
const fee = QTA;
const fmt = new Intl.NumberFormat('en-US', { maximumFractionDigits: 4 });
const format = (atoms, unit = QTA) => fmt.format(Number(atoms) / Number(unit));
function exact(value, unit = QTA) {
    const whole = (value / unit).toLocaleString('en-US');
    const fraction = (value % unit).toString().padStart(unit.toString().length - 1, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}
const short = value => value ? `${value.slice(0, 5)}…${value.slice(-4)}` : '—';
const routeFromUrl = () => ({
    create: location.pathname === '/create',
    bridge: location.pathname === '/bridge',
    market: new URLSearchParams(location.search).get('market'),
});
const key = value => new PublicKey(value);
const prettyError = error => {
    const message = error.message ?? String(error);
    if (/InsufficientFundsForRent|insufficient lamports|insufficient funds/i.test(message)) return 'Your wallet balance does not cover this transaction and its fees.';
    if (/Slippage|ExceededSlippage/i.test(message)) return 'The price moved. Refresh the quote and check your limit.';
    return message.split('\n')[0].slice(0, 220);
};

function atoms(text, decimals) {
    const value = String(text).trim().replace(',', '.');
    const match = /^(\d{1,12})(?:\.(\d*))?$/.exec(value);
    if (!match || (match[2]?.length ?? 0) > decimals) throw new Error('Enter a valid amount.');
    const result = BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0'));
    if (result <= 0n) throw new Error('Amount must be greater than zero.');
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

function Curve({ sold }) {
    const ref = useRef(null);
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
            const h = height - 46;
            const x = t => inset + w * t;
            const y = t => 13 + h * (1 - (0.25 / ((1 - t / 2) ** 2) - 0.25) / 0.75);
            ctx.font = '10px ui-monospace, monospace';
            ctx.fillStyle = '#83848a';
            ctx.strokeStyle = '#292c40';
            ctx.lineWidth = 1;
            for (let i = 0; i <= 3; i++) {
                const level = 13 + h * i / 3;
                ctx.beginPath(); ctx.moveTo(inset, level); ctx.lineTo(width - 20, level); ctx.stroke();
                ctx.fillText(['0.020','0.015','0.010','0.005'][i], 0, level + 3);
            }
            for (let i = 0; i <= 4; i++) {
                const point = x(i / 4);
                ctx.beginPath(); ctx.moveTo(point, 13); ctx.lineTo(point, 13 + h); ctx.stroke();
                ctx.fillText(String(i * 250), point - (i ? 10 : 2), height - 9);
            }
            const trace = end => { for (let i = 0; i <= 80; i++) { const t = end * i / 80; if (i) ctx.lineTo(x(t), y(t)); else ctx.moveTo(x(t), y(t)); } };
            const gradient = ctx.createLinearGradient(0, 8, 0, height - 21);
            gradient.addColorStop(0, '#91dcf540'); gradient.addColorStop(1, '#91dcf500');
            ctx.beginPath(); trace(1); ctx.lineTo(x(1), y(0)); ctx.lineTo(x(0), y(0)); ctx.closePath();
            ctx.fillStyle = gradient; ctx.fill();
            ctx.beginPath(); trace(1); ctx.strokeStyle = '#91dcf566'; ctx.lineWidth = 2; ctx.stroke();
            const p = Number(sold) / Number(CAP);
            ctx.beginPath(); trace(p); ctx.strokeStyle = '#91dcf5'; ctx.lineWidth = 2.4; ctx.stroke();
            ctx.setLineDash([3, 5]); ctx.strokeStyle = '#91dcf566'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x(p), y(p)); ctx.lineTo(x(p), y(0)); ctx.stroke(); ctx.setLineDash([]);
            ctx.beginPath(); ctx.arc(x(p), y(p), 9, 0, Math.PI * 2); ctx.fillStyle = '#91dcf534'; ctx.fill();
            ctx.beginPath(); ctx.arc(x(p), y(p), 4, 0, Math.PI * 2); ctx.fillStyle = '#91dcf5'; ctx.fill();
        };
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        draw();
        return () => observer.disconnect();
    }, [sold]);
    return <canvas ref={ref} className="chart" role="img" aria-label={`Bonding curve from 0.005 to 0.02 QTA. ${format(sold, TOK)} of 1,000 tokens sold.`}/>;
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
            ctx.fillStyle = '#a4a9be';
            ctx.strokeStyle = '#292c40';
            for (let i = 0; i <= 4; i++) {
                const price = high - (high - low) * i / 4;
                const row = y(price);
                ctx.fillText(priceText.format(price), 0, row + 3);
                ctx.beginPath(); ctx.moveTo(inset, row); ctx.lineTo(width - 10, row); ctx.stroke();
            }
            ctx.fillText('Earlier', inset, height - 8);
            ctx.textAlign = 'right';
            ctx.fillText('Latest', width - 10, height - 8);
            ctx.strokeStyle = '#91dcf5';
            ctx.lineWidth = 2;
            ctx.beginPath();
            values.forEach((value, index) => {
                if (index) ctx.lineTo(x(index), y(value));
                else ctx.moveTo(x(index), y(value));
            });
            ctx.stroke();
            ctx.fillStyle = '#91dcf5';
            values.forEach((value, index) => {
                ctx.beginPath(); ctx.arc(x(index), y(value), 3, 0, Math.PI * 2); ctx.fill();
            });
        };
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        draw();
        return () => observer.disconnect();
    }, [trades]);
    return <canvas ref={ref} className="chart" role="img" aria-label={`Execution prices for ${trades.length} trades. Latest price ${priceText.format(tradePrice(trades[0]))} QTA per token.`}/>;
}

function RecentTrades({ history, symbol }) {
    const { rows, error } = history ?? {};
    return <section className="panel recent-trades" aria-labelledby="trades-title">
        <h2 id="trades-title">Recent trades</h2>
        {rows?.length ? <div className="trade-scroll"><table>
            <thead><tr><th>Trader</th><th>Side</th><th>{symbol}</th><th>QTA</th><th>Venue</th><th>Time</th><th>Tx</th></tr></thead>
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

function AccountDialog({ wallet, config, balances, onWallet, close, perform, refresh }) {
    const [mode, setMode] = useState(storedVault() ? 'unlock' : 'create');
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState('');
    const stored = storedVault();
    async function submit(event) {
        event.preventDefault();
        const values = new FormData(event.currentTarget);
        const password = String(values.get('password'));
        setBusy(true); setError('');
        try {
            if (mode === 'create' && password !== values.get('repeat')) throw new Error('Passwords do not match.');
            const next = mode === 'create' ? await makeVault(password) : mode === 'restore' ? await restoreVault(values.get('backup'), password) : await unlockVault(stored, password);
            onWallet(next);
        } catch (err) {
            setError(prettyError(err));
        } finally {
            setBusy(false);
        }
    }
    if (wallet) return <Modal title="Your wallet" close={close}>
        <section className="account-panel">
            <div className="account-balance"><span>Native balance</span><strong>{format(balances.native)} <small>QTA</small></strong></div>
            <div className="copy-row"><span className="mono">{wallet.address}</span><button className="icon-btn" type="button" aria-label="Copy wallet address" onClick={() => navigator.clipboard.writeText(wallet.address)}><Copy size={17}/></button></div>
            <div className="wallet-actions">
                {config.faucet && <button className="primary" disabled={busy} onClick={async () => {
                    setBusy(true); setError('');
                    try { const result = await api('/api/faucet', authorize(wallet, faucetScope(config.genesis, wallet.address))); perform(result.signature, 'Test QTA received'); await refresh(); }
                    catch (err) { setError(prettyError(err)); } finally { setBusy(false); }
                }}>Get {format(BigInt(config.drip))} QTA</button>}
                <button className="secondary" onClick={downloadVault}><ArrowDownToLine size={16}/>Download backup</button>
                <button className="secondary" onClick={() => { onWallet(null); close(); }}><LockKeyhole size={16}/>Lock wallet</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="muted small">Your password encrypts the wallet. Save the backup file to restore it on another device.</p>
        </section>
    </Modal>;
    return <Modal title={mode === 'restore' ? 'Restore wallet' : mode === 'unlock' ? 'Unlock wallet' : 'Create wallet'} close={close}>
        <form className="modal-form" onSubmit={submit}>
            <p className="muted">{mode === 'unlock' ? short(stored?.address) : 'Falcon‑512 signs transactions in your browser.'}</p>
            {mode === 'restore' && <label>Backup file<input name="backup" type="file" accept=".json,application/json" required/></label>}
            <label>Password<input name="password" type="password" autoComplete={mode === 'create' ? 'new-password' : 'current-password'} minLength={mode === 'create' ? 10 : undefined} required placeholder={mode === 'create' ? 'At least 10 characters' : 'Wallet password'}/></label>
            {mode === 'create' && <label>Confirm password<input name="repeat" type="password" autoComplete="new-password" required/></label>}
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" className="primary" disabled={busy}>{busy ? 'Working…' : mode === 'unlock' ? 'Unlock' : mode === 'restore' ? 'Restore' : 'Create Falcon wallet'} <ArrowRight size={17}/></button>
            <button type="button" className="text-button" onClick={() => { setError(''); setMode(mode === 'restore' ? (stored ? 'unlock' : 'create') : 'restore'); }}>{mode === 'restore' ? 'Back' : 'Restore from file'}</button>
        </form>
    </Modal>;
}

function LaunchCoinForm({ back, submit, busy, ready, pending, warning }) {
    const [image, setImage] = useState(null);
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
        <a className="bracket" href="/" onClick={back}>Go back</a>
        <h1 id="create-title">Create a coin</h1>
        <form className="modal-form launch-form" onSubmit={event => { if (preparing || error) event.preventDefault(); else submit(event, image); }}>
            <label>Name<input name="name" placeholder="Coin name" minLength={2} maxLength={28} required/></label>
            <label>Ticker<input name="symbol" placeholder="Ticker symbol" minLength={2} maxLength={8} required/></label>
            <label>Description <textarea name="description" placeholder="Tell people what your coin is about" maxLength={DESCRIPTION_LIMIT} rows={4}/></label>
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
                {coinLinkFields.map(({ key, label, placeholder }) => <label key={key}>{label}<input type="text" inputMode="url" name={key} placeholder={placeholder} maxLength={200}/></label>)}
            </div></details>
            <div className="launch-cost"><span>Launchpad fee</span><strong>1 QTA</strong></div>
            <p className="muted small">Network fees and account rent also apply.</p>
            {(warning || error) && <p className="error" role="alert">{warning || error}</p>}
            <button type="submit" className="primary" disabled={!ready || busy || preparing || Boolean(error)}>{busy ? 'Submitting…' : pending ? 'Publish coin details' : 'Create coin'} <ArrowRight size={17}/></button>
        </form>
    </section>;
}

function quoteFor(market, pool, side, input) {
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
        const amount = atoms(input, 6);
        const after = side === 'buy' ? sold + amount : sold - amount;
        if (after > CAP || after < 0n) throw new Error('This amount exceeds the available curve inventory.');
        const price = side === 'buy' ? reserveAt(after) - reserveAt(sold) : reserveAt(sold) - reserveAt(after);
        return { amount, pay: side === 'buy' ? price : amount, get: side === 'buy' ? amount : price,
            limit: side === 'buy' ? (price * 101n + 99n) / 100n : price * 99n / 100n, fee, inputUnit: side === 'buy' ? QTA : TOK, outputUnit: side === 'buy' ? TOK : QTA };
    } catch (error) {
        return { error: error.message };
    }
}

function App() {
    const [app, setApp] = useState(null);
    const [config, setConfig] = useState(null);
    const [markets, setMarkets] = useState([]);
    const [ready, setReady] = useState(false);
    const [route, setRoute] = useState(routeFromUrl);
    const [connected, setConnected] = useState(false);
    const [wallet, setWallet] = useState(null);
    const [balances, setBalances] = useState({ native: 0n, wrapped: 0n, tokens: 0n });
    const [poolSnapshot, setPool] = useState(null);
    const [side, setSide] = useState('buy');
    const [input, setInput] = useState('');
    const [modal, setModal] = useState(null);
    const [pendingLaunch, setPendingLaunch] = useState(null);
    const [review, setReview] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null);
    const [warning, setWarning] = useState('');
    const [historySnapshot, setHistory] = useState(null);
    const [chartMode, setChartMode] = useState('price');

    const active = route.create || route.bridge ? null : route.market;
    const market = markets.find(item => item.curve === active);
    const historyData = historySnapshot?.curve === active ? historySnapshot : null;
    const pool = poolSnapshot?.mint === market?.mint ? poolSnapshot?.data : null;
    const label = identity(market);
    const sold = BigInt(market?.sold ?? 0n);
    const percent = Number(sold * 1000n / CAP) / 10;
    const quote = quoteFor(market, pool, side, input);
    const display = `${label.symbol} / QTA`;
    const entry = storedVault();
    const walletTitle = !entry ? 'Create wallet' : !wallet ? 'Open wallet' : `${format(balances.native)} QTA`;
    const amountUnit = side === 'buy' && market?.pool ? 'QTA' : label.symbol;
    const curveComplete = Boolean(market && sold === CAP && !market.pool);

    async function refresh(nextApp = app, nextWallet = wallet, nextMarket = market) {
        if (!nextApp) return;
        const [rows, labels, health] = await Promise.all([nextApp.markets(), api('/api/labels'), nextApp.rpc.request('getHealth')]);
        const ordered = rows.map(row => ({ ...row, label: labels[row.curve] })).sort((a, b) => Number(Boolean(a.pool)) - Number(Boolean(b.pool)) || a.mint.localeCompare(b.mint));
        setMarkets(ordered); setReady(true); setConnected(health === 'ok');
        const target = ordered.find(row => row.curve === nextMarket?.curve);
        if (nextWallet) setBalances(await nextApp.walletBalances(key(nextWallet.address), target ? key(target.mint) : undefined));
        setPool(target?.pool ? { mint: target.mint, data: await nextApp.poolBalances(key(target.mint)) } : null);
    }

    useEffect(() => {
        let cancelled = false;
        (async () => {
            try {
                const settings = await api('/api/config');
                const client = await connectLaunchpad(settings, `${location.origin}/rpc`);
                if (!cancelled) { setConfig(settings); setApp(client); }
            } catch (err) { if (!cancelled) setWarning(prettyError(err)); }
        })();
        return () => { cancelled = true; };
    }, []);

    useEffect(() => {
        if (!app) return;
        const update = () => refresh().catch(err => { setWarning(prettyError(err)); setConnected(false); });
        update();
        const timer = setInterval(update, 8000);
        return () => clearInterval(timer);
    }, [app, wallet, market?.curve]);

    useEffect(() => {
        const onNavigate = () => {
            setRoute(routeFromUrl());
            setInput(''); setSide('buy'); setPool(null); setChartMode('price'); setWarning('');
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
        setInput(''); setSide('buy'); setPool(null); setChartMode('price'); setWarning('');
        window.scrollTo(0, 0);
    }

    function setMarket(row) {
        navigate(`/?market=${row.curve}`);
    }

    function follow(event) {
        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        if (!busy) navigate(new URL(event.currentTarget.href).pathname);
    }

    function done(signature, title) {
        setMessage({ signature, title });
    }

    function requireWallet() {
        if (!wallet) { setModal('wallet'); return false; }
        return true;
    }

    function startReview(event) {
        event.preventDefault();
        if (!requireWallet() || !quote || quote.error || !market) return;
        const { amount, limit } = quote;
        const user = key(wallet.address);
        const instructions = market.pool ? app.swapIxs(user, key(market.mint), side, amount, limit) : app.tradeIxs(user, key(market.curve), side, amount, limit);
        const inName = side === 'buy' ? 'QTA' : label.symbol;
        const outName = side === 'buy' ? label.symbol : market.pool ? 'wQTA' : 'QTA';
        setReview({ title: side === 'buy' ? 'Review purchase' : 'Review sale', instructions,
            rows: [['Market', display], ['You pay', `${exact(quote.pay, quote.inputUnit)} ${inName}`],
                ['Estimated receive', `${exact(quote.get, quote.outputUnit)} ${outName}`],
                [side === 'buy' && !market.pool ? 'Maximum price' : 'Minimum received', `${exact(quote.limit, side === 'buy' && !market.pool ? QTA : quote.outputUnit)} ${side === 'buy' && !market.pool ? 'QTA' : outName}`],
                ...(market.pool ? [] : [['Launchpad fee', '1 QTA']])] });
    }

    async function submitReview() {
        if (!review || !wallet || busy) return;
        setBusy(true); setWarning('');
        try {
            const signature = await app.send(wallet, review.instructions);
            done(signature, review.success ?? 'Transaction confirmed');
            setReview(null); setInput('');
            await refresh();
        } catch (err) { setReview(prev => ({ ...prev, error: prettyError(err) })); }
        finally { setBusy(false); }
    }

    async function createMarket(event, image) {
        event.preventDefault();
        if (!app || busy || !requireWallet()) return;
        const values = new FormData(event.currentTarget);
        const name = String(values.get('name')).trim();
        const symbol = String(values.get('symbol')).trim().toUpperCase();
        const description = String(values.get('description')).trim().replace(/\r\n/g, '\n');
        if (!/^[a-zA-Z0-9 ._-]{2,28}$/.test(name) || !/^[A-Z0-9]{2,8}$/.test(symbol)) {
            setWarning('Check the name and ticker.'); return;
        }
        setBusy(true); setWarning('');
        let address = pendingLaunch?.address;
        try {
            const links = coinLinks(Object.fromEntries(coinLinkFields.map(({ key }) => [key, String(values.get(key)).trim()])));
            if (!address) {
                const { curve, instruction } = app.launchIx(key(wallet.address), crypto.getRandomValues(new BigUint64Array(1))[0]);
                const signature = await app.send(wallet, [instruction]);
                address = curve.toBase58();
                setPendingLaunch({ address, signature });
                done(signature, 'Coin launched');
            }
            const upload = image && { hash: image.hash, type: image.type, data: image.data };
            const fields = labelScope(config.genesis, address, name, symbol, description, upload?.hash ?? '', links);
            await api('/api/labels', { curve: address, name, symbol, description, image: upload, links, ...authorize(wallet, fields) });
            setPendingLaunch(null); setInput(''); setModal(null);
            setMarket({ curve: address });
            await refresh(app, wallet, { curve: address });
        } catch (err) {
            setWarning(address ? `Coin launched. ${prettyError(err)}` : prettyError(err));
        } finally { setBusy(false); }
    }

    function transfer(event) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
            const amount = atoms(data.get('amount'), 9);
            const recipient = key(String(data.get('recipient')).trim());
            if (recipient.toBase58() === wallet.address || recipient.equals(PublicKey.default)) throw new Error('Enter a different recipient address.');
            setModal(null);
            setReview({ title: 'Send QTA', rows: [['Recipient', recipient.toBase58()], ['Amount', `${exact(amount)} QTA`]],
                instructions: [SystemProgram.transfer({ fromPubkey: key(wallet.address), toPubkey: recipient, lamports: amount })] });
        } catch (err) { setWarning(prettyError(err)); }
    }

    return <>
        <header className="topbar"><div className="topbar-inner">
            <a className="brand" href="/" onClick={follow} aria-label="Quantana Launchpad"><span className="brand-icon"><Crosshair size={17}/></span>Quantana</a>
            <nav aria-label="Main navigation">
                <a className="bracket" aria-current={!active && !route.create && !route.bridge ? 'page' : undefined} href="/" onClick={follow}>Board</a>
                <a className="bracket" aria-current={route.bridge ? 'page' : undefined} href="/bridge" onClick={follow}>Bridge</a>
                <button type="button" className="bracket" onClick={() => { if (requireWallet()) setModal('send'); }}>Send QTA</button>
            </nav>
            <div className="top-actions"><span className="network"><i className={connected ? 'online' : ''}/>{connected ? 'Local testnet' : 'Connecting'}</span><button type="button" className="wallet-button" onClick={() => setModal('wallet')}><WalletIcon size={15}/>{walletTitle}</button></div>
        </div></header>
        <main className="wrap">
            {warning && !modal && !route.create && <div className="alert-bar" role="alert">{warning}<button className="icon-btn" aria-label="Dismiss message" onClick={() => setWarning('')}><X size={16}/></button></div>}
            {route.bridge ? config ? <Bridge app={app} api={api} atoms={atoms} balance={balances.native} genesis={config.genesis} wallet={wallet}
                openWallet={() => setModal('wallet')} refreshWallet={() => refresh().catch(err => setWarning(prettyError(err)))} prettyError={prettyError}/>
                : <div className="empty"><h1>Bridge</h1><p>Connecting to Quantana…</p></div>
                : route.create ? <LaunchCoinForm back={follow} busy={busy} ready={Boolean(app)} pending={pendingLaunch} warning={warning} submit={createMarket}/>
                : !active ? <Board coins={markets} open={setMarket} ready={ready} create={follow}/>
                : <>
            <div className="coin-breadcrumb"><a className="bracket" href="/" onClick={follow}>Go back</a>{market && <span>{display}</span>}</div>
            {market ? <div className="desk">
                <section className="panel market-panel" aria-label="Selected coin">
                    <div className="market-head">
                        <div className="market-identity"><TokenMark market={market} size="large"/><div><h1>{label.name} <span>({label.symbol})</span></h1><span className="market-address mono" title={market.mint}>{short(market.mint)} <button className="icon-btn" type="button" aria-label="Copy mint address" onClick={() => navigator.clipboard.writeText(market.mint)}><Copy size={13}/></button></span></div></div>
                        <span className={`stage ${market.pool ? 'graduated' : ''}`}><i/>{stage(market)}</span>
                    </div>
                    <div className="chart-caption"><div className="chart-options" aria-label="Chart view">
                        <button type="button" aria-pressed={chartMode === 'price'} onClick={() => setChartMode('price')}>Trade price</button>
                        <button type="button" aria-pressed={chartMode === 'curve'} onClick={() => setChartMode('curve')}>Bonding curve</button>
                    </div><span className="mono">QTA / token</span></div>
                    {chartMode === 'curve' ? <Curve sold={sold}/> : historyData?.rows?.length ? <Prices trades={historyData.rows}/> :
                        <div className="chart chart-empty"><Activity size={21}/><p>{historyData?.error ? 'Trade prices are temporarily unavailable.' : historyData?.rows ? 'The first trade will set the price here.' : 'Loading trade prices…'}</p></div>}
                </section>
                <section className="panel order-panel" aria-label="Trade">
                    <form onSubmit={startReview}>
                        <div className="order-tabs" aria-label="Trade direction"><button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setInput(''); }}>Buy</button><button type="button" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setInput(''); }}>Sell</button></div>
                        <label className="amount-box"><span>{side === 'buy' && market.pool ? 'You pay' : 'Token amount'}</span><strong><input aria-label="Trade amount" placeholder="0.00" value={input} inputMode="decimal" onChange={event => setInput(event.target.value)} disabled={busy || curveComplete}/><span>{amountUnit}</span></strong></label>
                        <div className="amount-presets" aria-label="Quick amounts">
                            {(amountUnit === 'QTA' && market.pool && side === 'buy' ? ['0.1', '0.5', '1'] : ['1', '5', '10']).map(amount =>
                                <button key={amount} type="button" disabled={busy || curveComplete} onClick={() => setInput(amount)}>{amount} {amountUnit}</button>)}
                        </div>
                        <div className="quote-lines">
                            <div><span>{side === 'buy' && !market.pool ? 'Estimated cost' : 'Estimated receive'}</span><b>{quote && !quote.error ? `${format(side === 'buy' && !market.pool ? quote.pay : quote.get, side === 'buy' && !market.pool ? QTA : quote.outputUnit)} ${side === 'buy' && market.pool ? label.symbol : side === 'sell' && market.pool ? 'wQTA' : 'QTA'}` : '—'}</b></div>
                            <div><span>{market.pool ? 'Raydium fee' : 'Launchpad fee'}</span><b>{market.pool ? pool ? `${fmt.format(Number(pool.tradeFeeRate) / 10_000)}%` : '—' : '1 QTA'}</b></div>
                            <div><span>Wallet balance</span><b>{wallet ? side === 'sell' ? `${format(balances.tokens, TOK)} ${label.symbol}` : `${format(balances.native)} QTA` : '—'}</b></div>
                        </div>
                        {quote?.error && <div className="error small" role="status">{quote.error}</div>}
                        {curveComplete ? <button className="primary order-submit" type="button" onClick={() => {
                            if (requireWallet()) setReview({ title: 'Graduate to Raydium', rows: [['Market', display], ['Starting liquidity', '500 tokens + 10 QTA'], ['Launchpad fee', '1 QTA']], instructions: app.migrateIxs(key(wallet.address), key(market.curve)) });
                        }}>Migrate to Raydium <ArrowUpRight size={17}/></button> : <button className={`primary order-submit ${side === 'sell' ? 'sell' : ''}`} type={wallet ? 'submit' : 'button'} disabled={busy || Boolean(wallet && (!quote || quote.error))} onClick={wallet ? undefined : () => setModal('wallet')}>{wallet ? 'Review trade' : walletTitle}<ArrowRight size={17}/></button>}
                    </form>
                    {wallet && balances.wrapped > 0n ? <button className="text-button unwrap" onClick={() => setReview({ title: 'Unwrap to native QTA', rows: [['Amount', `${format(balances.wrapped)} wQTA`]], instructions: [app.unwrapIx(key(wallet.address))] })}>Unwrap {format(balances.wrapped)} wQTA <ArrowUpRight size={14}/></button> : <div className="signer-note"><ShieldCheck size={15}/> Falcon‑512 · signed in the browser</div>}
                </section>
                <section className="panel coin-info" aria-label="Coin information">
                    <div className="coin-info-banner"><TokenMark market={market} size="info-mark"/><div><h2>{label.name}</h2><p className="mono">{label.symbol}</p><p className="card-creator" title={market.creator}>Created by {short(market.creator)}</p></div></div>
                    {label.description && <p className="coin-description">{label.description}</p>}
                    {label.links && <div className="coin-links">{coinLinkFields.filter(({ key }) => label.links[key]).map(({ key, label: title }) =>
                        <a key={key} href={label.links[key]} target="_blank" rel="noopener noreferrer">{title} <ArrowUpRight size={12}/></a>)}</div>}
                    <div className="detail-progress"><span>Bonding curve progress</span><strong>{fmt.format(percent)}%</strong></div>
                    <progress className="progress-track" aria-label="Bonding curve progress" value={percent} max={100}/>
                    <dl className="review-rows market-metrics"><div><dt>Sold on curve</dt><dd>{format(sold, TOK)} / 1,000</dd></div><div><dt>Raised</dt><dd>{format(BigInt(market.raisedAtoms))} QTA</dd></div><div><dt>{market.pool ? 'Pool reserve' : 'Until Raydium'}</dt><dd>{market.pool ? pool ? `${format(pool.quote)} QTA` : '—' : `${format(10n * QTA - BigInt(market.raisedAtoms))} QTA`}</dd></div></dl>
                </section>
                <RecentTrades history={historyData} symbol={label.symbol}/>
            </div> : <section className="panel empty"><Activity size={25}/><h1>{ready ? 'Coin not found' : 'Loading coin'}</h1><p>{ready ? 'Choose a coin from the board.' : 'Reading live market data.'}</p></section>}
            </>}
            <footer><span><CircleHelp size={15}/> Testnet · QTA has no market value</span><span className="mono">{config ? `Genesis ${short(config.genesis)}` : 'Quantana'}</span></footer>
        </main>
        {modal === 'wallet' && config && <AccountDialog wallet={wallet} config={config} balances={balances} onWallet={setWallet} close={() => setModal(null)} perform={done} refresh={refresh}/>}
        {modal === 'send' && <Modal title="Send QTA" close={() => { setModal(null); setWarning(''); }}><form className="modal-form" onSubmit={transfer}><label>Recipient address<input name="recipient" required autoComplete="off" placeholder="Quantana address"/></label><label>Amount QTA<input name="amount" inputMode="decimal" required placeholder="0.00"/></label>{warning && <p className="error" role="alert">{warning}</p>}<button className="primary" type="submit">Review transfer <ArrowRight size={17}/></button></form></Modal>}
        {review && <Modal title={review.title} close={() => { if (!busy) setReview(null); }}><div className="modal-form"><dl className="review-rows">{review.rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl><p className="muted small">Network fees apply. New accounts may also require a rent deposit.</p>{review.error && <p className="error" role="alert">{review.error}</p>}<button className="primary" disabled={busy} onClick={submitReview}>{busy ? 'Confirming…' : 'Sign with Falcon‑512'} <ArrowRight size={17}/></button></div></Modal>}
        {message && <aside className="toast" role="status"><Check size={18}/><div><b>{message.title}</b><button title={message.signature} className="text-button" onClick={() => navigator.clipboard.writeText(message.signature)}>{short(message.signature)} <Copy size={12}/></button></div><button className="icon-btn" aria-label="Dismiss notification" onClick={() => setMessage(null)}><X size={16}/></button></aside>}
    </>;
}

createRoot(document.getElementById('root')).render(<App/>);
