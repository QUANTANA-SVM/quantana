import React, { useEffect, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Activity, ArrowDownToLine, ArrowDownUp, ArrowRight, ArrowUpRight, Check, ChevronRight, CircleHelp,
    Copy, Crosshair, LockKeyhole, Plus, Search, ShieldCheck, Wallet as WalletIcon, X } from 'lucide-react';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { CAP, QTA, connectLaunchpad, reserveAt } from '../launchpad-client.mjs';
import { authorize, faucetScope, labelScope } from './proofs.mjs';
import { downloadVault, makeVault, restoreVault, storedVault, unlockVault } from './vault.mjs';
import '@fontsource-variable/manrope';
import './app.css';

const TOK = 1_000_000n;
const fee = QTA;
const fmt = new Intl.NumberFormat('ru-RU', { maximumFractionDigits: 4 });
const format = (atoms, unit = QTA) => fmt.format(Number(atoms) / Number(unit));
function exact(value, unit = QTA) {
    const whole = (value / unit).toLocaleString('ru-RU');
    const fraction = (value % unit).toString().padStart(unit.toString().length - 1, '0').replace(/0+$/, '');
    return fraction ? `${whole},${fraction}` : whole;
}
const short = value => value ? `${value.slice(0, 5)}…${value.slice(-4)}` : '—';
const key = value => new PublicKey(value);
const identity = market => market?.label ?? { name: market ? `Токен ${market.mint.slice(0, 4)}` : 'Рынок', symbol: market?.mint.slice(0, 4).toUpperCase() ?? '—' };
const stage = market => market?.pool ? 'Raydium' : BigInt(market?.sold ?? 0) === CAP ? 'К миграции' : 'Кривая';
const prettyError = error => {
    const message = error.message ?? String(error);
    if (/InsufficientFundsForRent|insufficient lamports|insufficient funds/i.test(message)) return 'На кошельке недостаточно средств для операции и комиссии.';
    if (/Slippage|ExceededSlippage/i.test(message)) return 'Цена изменилась. Обнови расчёт и проверь новый лимит.';
    return message.split('\n')[0].slice(0, 220);
};

function atoms(text, decimals) {
    const value = String(text).trim().replace(',', '.');
    const match = /^(\d{1,12})(?:\.(\d*))?$/.exec(value);
    if (!match || (match[2]?.length ?? 0) > decimals) throw new Error('Введи корректную сумму.');
    const result = BigInt(match[1]) * 10n ** BigInt(decimals) + BigInt((match[2] ?? '').padEnd(decimals, '0'));
    if (result <= 0n) throw new Error('Сумма должна быть больше нуля.');
    return result;
}

async function api(path, payload) {
    const response = await fetch(path, payload ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(payload) } : {});
    const result = await response.json();
    if (!response.ok) throw new Error(result.error);
    return result;
}

function TokenMark({ market, size = '' }) {
    const text = identity(market).symbol.slice(0, 2);
    const variant = market ? [...market.mint.slice(0, 8)].reduce((sum, char) => sum + char.charCodeAt(0), 0) % 4 : 0;
    return <span aria-hidden="true" className={`token-mark tone-${variant} ${size}`}><span>{text}</span></span>;
}

function Modal({ title, children, close }) {
    const ref = useRef(null);
    useEffect(() => {
        const dialog = ref.current;
        dialog.showModal();
        return () => { if (dialog.open) dialog.close(); };
    }, []);
    return <dialog ref={ref} aria-labelledby="modal-title" onCancel={event => { event.preventDefault(); close(); }}>
        <section className="modal-shell"><header><h2 id="modal-title">{title}</h2><button className="icon-btn" type="button" aria-label="Закрыть" onClick={close}><X size={19}/></button></header>{children}</section>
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
            ctx.strokeStyle = '#282a2d';
            ctx.lineWidth = 1;
            for (let i = 0; i <= 3; i++) {
                const level = 13 + h * i / 3;
                ctx.beginPath(); ctx.moveTo(inset, level); ctx.lineTo(width - 20, level); ctx.stroke();
                ctx.fillText(['0,020','0,015','0,010','0,005'][i], 0, level + 3);
            }
            for (let i = 0; i <= 4; i++) {
                const point = x(i / 4);
                ctx.beginPath(); ctx.moveTo(point, 13); ctx.lineTo(point, 13 + h); ctx.stroke();
                ctx.fillText(String(i * 250), point - (i ? 10 : 2), height - 9);
            }
            const trace = end => { for (let i = 0; i <= 80; i++) { const t = end * i / 80; if (i) ctx.lineTo(x(t), y(t)); else ctx.moveTo(x(t), y(t)); } };
            const gradient = ctx.createLinearGradient(0, 8, 0, height - 21);
            gradient.addColorStop(0, '#d7fa5440'); gradient.addColorStop(1, '#d7fa5400');
            ctx.beginPath(); trace(1); ctx.lineTo(x(1), y(0)); ctx.lineTo(x(0), y(0)); ctx.closePath();
            ctx.fillStyle = gradient; ctx.fill();
            ctx.beginPath(); trace(1); ctx.strokeStyle = '#d7fa5466'; ctx.lineWidth = 2; ctx.stroke();
            const p = Number(sold) / Number(CAP);
            ctx.beginPath(); trace(p); ctx.strokeStyle = '#dcfc6b'; ctx.lineWidth = 2.4; ctx.stroke();
            ctx.setLineDash([3, 5]); ctx.strokeStyle = '#d7fa5466'; ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(x(p), y(p)); ctx.lineTo(x(p), y(0)); ctx.stroke(); ctx.setLineDash([]);
            ctx.beginPath(); ctx.arc(x(p), y(p), 9, 0, Math.PI * 2); ctx.fillStyle = '#d7fa5434'; ctx.fill();
            ctx.beginPath(); ctx.arc(x(p), y(p), 4, 0, Math.PI * 2); ctx.fillStyle = '#dcfc6b'; ctx.fill();
        };
        const observer = new ResizeObserver(draw);
        observer.observe(canvas);
        draw();
        return () => observer.disconnect();
    }, [sold]);
    return <canvas ref={ref} className="chart" role="img" aria-label={`Кривая цены от 0,005 до 0,02 QTA. Продано ${format(sold, TOK)} из 1000 токенов.`}/>;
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
            if (mode === 'create' && password !== values.get('repeat')) throw new Error('Пароли не совпадают.');
            const next = mode === 'create' ? await makeVault(password) : mode === 'restore' ? await restoreVault(values.get('backup'), password) : await unlockVault(stored, password);
            onWallet(next);
        } catch (err) {
            setError(prettyError(err));
        } finally {
            setBusy(false);
        }
    }
    if (wallet) return <Modal title="Твой кошелёк" close={close}>
        <section className="account-panel">
            <div className="account-balance"><span>Нативный баланс</span><strong>{format(balances.native)} <small>QTA</small></strong></div>
            <div className="copy-row"><span className="mono">{wallet.address}</span><button className="icon-btn" type="button" aria-label="Копировать адрес кошелька" onClick={() => navigator.clipboard.writeText(wallet.address)}><Copy size={17}/></button></div>
            <div className="wallet-actions">
                {config.faucet && <button className="primary" disabled={busy} onClick={async () => {
                    setBusy(true); setError('');
                    try { const result = await api('/api/faucet', authorize(wallet, faucetScope(config.genesis, wallet.address))); perform(result.signature, 'Тестовые QTA получены'); await refresh(); }
                    catch (err) { setError(prettyError(err)); } finally { setBusy(false); }
                }}>Получить {format(BigInt(config.drip))} QTA</button>}
                <button className="secondary" onClick={downloadVault}><ArrowDownToLine size={16}/>Резервная копия</button>
                <button className="secondary" onClick={() => { onWallet(null); close(); }}><LockKeyhole size={16}/>Заблокировать</button>
            </div>
            {error && <p className="error" role="alert">{error}</p>}
            <p className="muted small">Ключ шифруется паролем. Сохрани файл резервной копии, чтобы открыть кошелёк на другом устройстве.</p>
        </section>
    </Modal>;
    return <Modal title={mode === 'restore' ? 'Восстановить кошелёк' : mode === 'unlock' ? 'Разблокировать кошелёк' : 'Создать кошелёк'} close={close}>
        <form className="modal-form" onSubmit={submit}>
            <p className="muted">{mode === 'unlock' ? short(stored?.address) : 'Falcon‑512 подписывает сделки прямо в браузере.'}</p>
            {mode === 'restore' && <label>Файл резервной копии<input name="backup" type="file" accept=".json,application/json" required/></label>}
            <label>Пароль<input name="password" type="password" autoComplete={mode === 'create' ? 'new-password' : 'current-password'} minLength={mode === 'create' ? 10 : undefined} required placeholder={mode === 'create' ? 'Минимум 10 символов' : 'Пароль кошелька'}/></label>
            {mode === 'create' && <label>Повтори пароль<input name="repeat" type="password" autoComplete="new-password" required/></label>}
            {error && <p className="error" role="alert">{error}</p>}
            <button type="submit" className="primary" disabled={busy}>{busy ? 'Подождите…' : mode === 'unlock' ? 'Разблокировать' : mode === 'restore' ? 'Восстановить' : 'Создать Falcon-кошелёк'} <ArrowRight size={17}/></button>
            <button type="button" className="text-button" onClick={() => { setError(''); setMode(mode === 'restore' ? (stored ? 'unlock' : 'create') : 'restore'); }}>{mode === 'restore' ? 'Назад' : 'Восстановить из файла'}</button>
        </form>
    </Modal>;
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
            if (receive < 2n) throw new Error('Сумма слишком мала для свопа.');
            return { amount, pay: amount, get: receive, limit: receive * 99n / 100n, fee: tradeFee, outputUnit: side === 'buy' ? TOK : QTA, inputUnit: side === 'buy' ? QTA : TOK };
        }
        const amount = atoms(input, 6);
        const after = side === 'buy' ? sold + amount : sold - amount;
        if (after > CAP || after < 0n) throw new Error('Сумма превышает доступный объём кривой.');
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
    const [active, setActive] = useState(new URLSearchParams(location.search).get('market'));
    const [connected, setConnected] = useState(false);
    const [wallet, setWallet] = useState(null);
    const [balances, setBalances] = useState({ native: 0n, wrapped: 0n, tokens: 0n });
    const [poolSnapshot, setPool] = useState(null);
    const [side, setSide] = useState('buy');
    const [input, setInput] = useState('');
    const [search, setSearch] = useState('');
    const [filter, setFilter] = useState('all');
    const [modal, setModal] = useState(null);
    const [review, setReview] = useState(null);
    const [busy, setBusy] = useState(false);
    const [message, setMessage] = useState(null);
    const [warning, setWarning] = useState('');

    const market = markets.find(item => item.curve === active) ?? markets[0];
    const pool = poolSnapshot?.mint === market?.mint ? poolSnapshot?.data : null;
    const label = identity(market);
    const sold = BigInt(market?.sold ?? 0n);
    const percent = Number(sold * 1000n / CAP) / 10;
    const quote = quoteFor(market, pool, side, input);
    const display = `${label.symbol} / QTA`;
    const entry = storedVault();
    const walletTitle = !entry ? 'Создать кошелёк' : !wallet ? 'Открыть кошелёк' : `${format(balances.native)} QTA`;

    async function refresh(nextApp = app, nextWallet = wallet, nextMarket = market) {
        if (!nextApp) return;
        const [rows, labels, health] = await Promise.all([nextApp.markets(), api('/api/labels'), nextApp.rpc.request('getHealth')]);
        const ordered = rows.map(row => ({ ...row, label: labels[row.curve] })).sort((a, b) => Number(Boolean(a.pool)) - Number(Boolean(b.pool)) || a.mint.localeCompare(b.mint));
        setMarkets(ordered); setConnected(health === 'ok');
        const target = ordered.find(row => row.curve === nextMarket?.curve) ?? ordered[0];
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
        const update = () => refresh().then(() => setWarning('')).catch(err => { setWarning(prettyError(err)); setConnected(false); });
        update();
        const timer = setInterval(update, 8000);
        return () => clearInterval(timer);
    }, [app, wallet, market?.curve]);

    function setMarket(row) {
        setActive(row.curve); setInput(''); setPool(null);
        history.replaceState(null, '', `?market=${row.curve}`);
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
        setReview({ title: side === 'buy' ? 'Подтвердить покупку' : 'Подтвердить продажу', instructions,
            rows: [['Рынок', display], ['Отдаёшь', `${exact(quote.pay, quote.inputUnit)} ${inName}`],
                ['Получаешь ≈', `${exact(quote.get, quote.outputUnit)} ${outName}`],
                [side === 'buy' && !market.pool ? 'Максимум цены' : 'Минимум к получению', `${exact(quote.limit, side === 'buy' && !market.pool ? QTA : quote.outputUnit)} ${side === 'buy' && !market.pool ? 'QTA' : outName}`],
                ...(market.pool ? [] : [['Комиссия launchpad', '1 QTA']])] });
    }

    async function submitReview() {
        if (!review || !wallet || busy) return;
        setBusy(true); setWarning('');
        try {
            const signature = await app.send(wallet, review.instructions);
            done(signature, review.success ?? 'Транзакция подтверждена');
            setReview(null); setInput('');
            await refresh();
        } catch (err) { setReview(prev => ({ ...prev, error: prettyError(err) })); }
        finally { setBusy(false); }
    }

    async function createMarket(event) {
        event.preventDefault();
        if (!requireWallet() || busy) return;
        const values = new FormData(event.currentTarget);
        const name = String(values.get('name')).trim();
        const symbol = String(values.get('symbol')).trim().toUpperCase();
        if (!/^[\p{L}\p{N} ._-]{2,28}$/u.test(name) || !/^[A-Z0-9]{2,8}$/.test(symbol)) {
            setWarning('Проверь название и тикер.'); return;
        }
        setBusy(true); setWarning('');
        try {
            const { curve, instruction } = app.launchIx(key(wallet.address), crypto.getRandomValues(new BigUint64Array(1))[0]);
            const signature = await app.send(wallet, [instruction]);
            const address = curve.toBase58();
            setActive(address); setInput(''); setModal(null);
            history.replaceState(null, '', `?market=${address}`);
            done(signature, 'Токен выпущен');
            try { await api('/api/labels', { curve: address, name, symbol, ...authorize(wallet, labelScope(config.genesis, address, name, symbol)) }); }
            catch (err) { setWarning(`Токен выпущен. ${prettyError(err)}`); }
            await refresh(app, wallet, { curve: address });
        } catch (err) { setWarning(prettyError(err)); }
        finally { setBusy(false); }
    }

    function transfer(event) {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        try {
            const amount = atoms(data.get('amount'), 9);
            const recipient = key(String(data.get('recipient')).trim());
            if (recipient.toBase58() === wallet.address || recipient.equals(PublicKey.default)) throw new Error('Укажи другой адрес получателя.');
            setModal(null);
            setReview({ title: 'Отправить QTA', rows: [['Получатель', recipient.toBase58()], ['Сумма', `${exact(amount)} QTA`]],
                instructions: [SystemProgram.transfer({ fromPubkey: key(wallet.address), toPubkey: recipient, lamports: amount })] });
        } catch (err) { setWarning(prettyError(err)); }
    }

    const visible = markets.filter(row => {
        const phrase = `${identity(row).name} ${identity(row).symbol} ${row.mint}`.toLowerCase();
        return phrase.includes(search.trim().toLowerCase()) && (filter === 'all' || (filter === 'pool' ? row.pool : !row.pool));
    });
    const open = markets.filter(row => !row.pool).length;

    return <>
        <header className="topbar"><div className="topbar-inner">
            <a className="brand" href="/" aria-label="Quantana Launchpad"><span className="brand-icon"><Crosshair size={19}/></span>Quantana</a>
            <nav><a className="nav-active" href="#market-list">Рынки</a><button type="button" onClick={() => { if (requireWallet()) setModal('send'); }}>Переводы</button></nav>
            <div className="top-actions"><span className="network"><i className={connected ? 'online' : ''}/>{connected ? 'Локальная сеть' : 'Подключение'}</span><button type="button" className="wallet-button" onClick={() => setModal('wallet')}><WalletIcon size={16}/>{walletTitle}</button></div>
        </div></header>
        <main className="wrap">
            <section className="page-head"><div><div className="section-label"><Activity size={14}/> Quantana Launchpad</div><h1>Рынок запусков</h1><p>Выпускай и торгуй токенами за нативные QTA.</p></div><button className="primary" disabled={!app || busy} onClick={() => { if (requireWallet()) setModal('launch'); }}><Plus size={19}/>Запустить токен</button></section>
            {warning && !modal && <div className="alert-bar" role="alert">{warning}<button className="icon-btn" aria-label="Закрыть сообщение" onClick={() => setWarning('')}><X size={16}/></button></div>}
            <div className="desk">
                <section className="panel market-panel" aria-label="Выбранный рынок">
                    {market ? <>
                        <div className="market-head"><div className="market-identity"><TokenMark market={market} size="large"/><div><h2>{label.name} <span>{label.symbol}</span></h2><span className="muted mono market-address" title={market.mint}>{short(market.mint)} <button className="icon-btn" aria-label="Копировать mint" onClick={() => navigator.clipboard.writeText(market.mint)}><Copy size={13}/></button></span></div></div><span className={`stage ${market.pool ? 'graduated' : ''}`}><i/>{stage(market)}</span></div>
                        <div className="chart-caption"><span>Кривая запуска</span><span className="mono">QTA / токен</span></div>
                        <Curve sold={sold}/>
                        <div className="market-metrics"><div><span>Продано на кривой</span><strong>{format(sold, TOK)} <small>/ 1 000</small></strong></div><div><span>Собрано</span><strong>{format(BigInt(market.raisedAtoms))} <small>QTA</small></strong></div><div><span>{market.pool ? 'Резерв пула' : 'До перехода в Raydium'}</span><strong>{market.pool ? pool ? format(pool.quote) : '—' : format(10n * QTA - BigInt(market.raisedAtoms))} <small>QTA</small></strong></div></div>
                        <progress className="progress-track" aria-label="Заполнение кривой" value={percent} max={100}/>
                    </> : <div className="empty"><Activity size={29}/><h2>{app ? 'Рынков пока нет' : 'Подключаемся к Quantana'}</h2><p>{app ? 'Первый токен появится здесь после выпуска.' : 'Читаем состояние локальной сети.'}</p></div>}
                </section>
                <section className="panel order-panel" aria-label="Сделка">
                    <div className="order-head"><div><h2>Сделка</h2><p className="mono">{market ? display : '—'}</p></div><ArrowDownUp size={19}/></div>
                    <form onSubmit={startReview}>
                        <div className="order-tabs" aria-label="Направление сделки"><button type="button" aria-pressed={side === 'buy'} onClick={() => { setSide('buy'); setInput(''); }}>Купить</button><button type="button" aria-pressed={side === 'sell'} onClick={() => { setSide('sell'); setInput(''); }}>Продать</button></div>
                        <label className="amount-box"><span>{side === 'buy' && market?.pool ? 'Отдаёшь' : 'Количество токенов'}</span><strong><input aria-label="Сумма сделки" placeholder="0,00" value={input} inputMode="decimal" onChange={event => setInput(event.target.value)} disabled={!market || busy || sold === CAP && !market.pool}/><span>{side === 'buy' && market?.pool ? 'QTA' : label.symbol}</span></strong></label>
                        <div className="quote-lines">
                            <div><span>{side === 'buy' && market?.pool ? 'Получишь ≈' : side === 'buy' ? 'Цена сделки ≈' : 'Получишь ≈'}</span><b>{quote && !quote.error ? `${format(side === 'buy' && !market?.pool ? quote.pay : quote.get, side === 'buy' && !market?.pool ? QTA : quote.outputUnit)} ${side === 'buy' && market?.pool ? label.symbol : side === 'sell' && market?.pool ? 'wQTA' : 'QTA'}` : '—'}</b></div>
                            <div><span>{market?.pool ? 'Комиссия Raydium' : 'Комиссия launchpad'}</span><b>{market?.pool ? pool ? `${fmt.format(Number(pool.tradeFeeRate) / 10_000)}%` : '—' : '1 QTA'}</b></div>
                            <div><span>В кошельке</span><b>{wallet ? side === 'sell' ? `${format(balances.tokens, TOK)} ${label.symbol}` : `${format(balances.native)} QTA` : '—'}</b></div>
                        </div>
                        {quote?.error && <div className="error small" role="status">{quote.error}</div>}
                        {sold === CAP && market && !market.pool ? <button className="primary order-submit" type="button" onClick={() => {
                            if (requireWallet()) setReview({ title: 'Миграция в Raydium', rows: [['Рынок', display], ['Начальные резервы', '500 токенов + 10 QTA'], ['Комиссия launchpad', '1 QTA']], instructions: app.migrateIxs(key(wallet.address), key(market.curve)) });
                        }}>Перенести в Raydium <ArrowUpRight size={18}/></button> : <button className="primary order-submit" type={wallet ? 'submit' : 'button'} disabled={!market || busy || Boolean(wallet && (!quote || quote.error))} onClick={wallet ? undefined : () => setModal('wallet')}>{wallet ? 'Проверить сделку' : walletTitle}<ArrowRight size={18}/></button>}
                    </form>
                    {wallet && balances.wrapped > 0n ? <button className="text-button unwrap" onClick={() => setReview({ title: 'Вывести нативные QTA', rows: [['Сумма', `${format(balances.wrapped)} wQTA`]], instructions: [app.unwrapIx(key(wallet.address))] })}>Развернуть {format(balances.wrapped)} wQTA <ArrowUpRight size={14}/></button> : <div className="signer-note"><ShieldCheck size={15}/> Falcon‑512 · подпись в браузере</div>}
                </section>
            </div>
            <section className="panel markets" id="market-list" aria-label="Список рынков">
                <div className="markets-head"><div><h2>Рынки</h2><span className="muted small">{markets.length} всего · {open} на кривой</span></div><div className="markets-tools"><div className="filters">{[['all','Все'],['curve','Кривая'],['pool','Raydium']].map(([value, name]) => <button key={value} className={filter === value ? 'on' : ''} type="button" onClick={() => setFilter(value)}>{name}</button>)}</div><label className="search"><Search size={16}/><input aria-label="Найти рынок" placeholder="Тикер или mint" value={search} onChange={event => setSearch(event.target.value)}/></label></div></div>
                <div className="rows"><div className="row row-labels"><span>Токен</span><span>Этап</span><span>Продано</span><span>Собрано</span><span/></div>
                    {visible.map(row => <button type="button" className={`row ${row.curve === market?.curve ? 'selected' : ''}`} key={row.curve} onClick={() => setMarket(row)}><span className="row-identity"><TokenMark market={row}/><span><b>{identity(row).name}</b><small>{identity(row).symbol}</small></span></span><span className={row.pool ? 'muted' : 'lime'}>{stage(row)}</span><span className="mono">{format(BigInt(row.sold), TOK)}</span><span className="mono">{format(BigInt(row.raisedAtoms))} QTA</span><ChevronRight size={15}/></button>)}
                    {visible.length === 0 && <p className="table-empty">{markets.length ? 'По этому запросу рынков нет.' : 'Здесь появятся выпущенные токены.'}</p>}
                </div>
            </section>
            <footer><span><CircleHelp size={15}/> Тестовая сеть · QTA без рыночной стоимости</span><span className="mono">{config ? `Genesis ${short(config.genesis)}` : 'Quantana'}</span></footer>
        </main>
        {modal === 'wallet' && config && <AccountDialog wallet={wallet} config={config} balances={balances} onWallet={setWallet} close={() => setModal(null)} perform={done} refresh={refresh}/>}
        {modal === 'launch' && <Modal title="Запустить токен" close={() => { if (!busy) { setModal(null); setWarning(''); } }}><form className="modal-form" onSubmit={createMarket}>
            <label>Название<input name="name" placeholder="Атлас" minLength={2} maxLength={28} required/></label><label>Тикер<input name="symbol" placeholder="ATLAS" minLength={2} maxLength={8} required/></label>
            <dl className="review-rows"><div><dt>Выпуск</dt><dd>1 500 токенов</dd></div><div><dt>На кривой</dt><dd>1 000 токенов</dd></div><div><dt>Комиссия launchpad</dt><dd>1 QTA</dd></div></dl>
            {warning && <p className="error" role="alert">{warning}</p>}<button type="submit" className="primary" disabled={busy}>{busy ? 'Отправляем…' : 'Подписать выпуск'} <ArrowRight size={17}/></button></form></Modal>}
        {modal === 'send' && <Modal title="Перевод QTA" close={() => { setModal(null); setWarning(''); }}><form className="modal-form" onSubmit={transfer}><label>Адрес получателя<input name="recipient" required autoComplete="off" placeholder="Адрес в Quantana"/></label><label>Сумма QTA<input name="amount" inputMode="decimal" required placeholder="0,00"/></label>{warning && <p className="error" role="alert">{warning}</p>}<button className="primary" type="submit">Проверить перевод <ArrowRight size={17}/></button></form></Modal>}
        {review && <Modal title={review.title} close={() => { if (!busy) setReview(null); }}><div className="modal-form"><dl className="review-rows">{review.rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd>{value}</dd></div>)}</dl><p className="muted small">Сеть спишет комиссию за подпись. Для новых счетов может понадобиться резерв.</p>{review.error && <p className="error" role="alert">{review.error}</p>}<button className="primary" disabled={busy} onClick={submitReview}>{busy ? 'Подтверждаем…' : 'Подписать Falcon‑512'} <ArrowRight size={17}/></button></div></Modal>}
        {message && <aside className="toast" role="status"><Check size={18}/><div><b>{message.title}</b><button title={message.signature} className="text-button" onClick={() => navigator.clipboard.writeText(message.signature)}>{short(message.signature)} <Copy size={12}/></button></div><button className="icon-btn" aria-label="Убрать уведомление" onClick={() => setMessage(null)}><X size={16}/></button></aside>}
    </>;
}

createRoot(document.getElementById('root')).render(<App/>);
