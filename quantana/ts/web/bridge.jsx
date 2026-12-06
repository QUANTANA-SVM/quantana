import React, { useEffect, useState } from 'react';
import { ArrowDownUp, ArrowRight, Check, Copy, Crosshair, Layers3, ShieldCheck } from 'lucide-react';
import { PublicKey } from '@solana/web3.js';
import { BRIDGE_CAP, BRIDGE_DECIMALS, lockQtaIx, outboundAddress, QTA_RATIO } from '../bridge-instructions.mjs';
import { authorize, bridgeScope } from './proofs.mjs';

const TOKEN = 10n ** BigInt(BRIDGE_DECIMALS);
const networkName = { solana: 'Solana localnet', quantana: 'Quantana Mainnet' };
const assetName = { solana: 'TEST', quantana: 'QTA' };
const destination = source => source === 'solana' ? 'quantana' : 'solana';
const minimum = (a, b) => a < b ? a : b;
const short = value => `${value.slice(0, 6)}…${value.slice(-5)}`;
const display = atoms => (Number(atoms) / Number(TOKEN)).toLocaleString('en-US', { maximumFractionDigits: 6 });

function storedTransfer(key) {
    try {
        return JSON.parse(localStorage.getItem(key));
    } catch {
        return null;
    }
}

function CopyValue({ value, label }) {
    const [copied, setCopied] = useState(false);
    return <button className="text-button mono bridge-copy" type="button" aria-label={`Copy ${label}`} title={value} onClick={async () => {
        await navigator.clipboard.writeText(value);
        setCopied(true);
    }}>{short(value)} {copied ? <Check size={13}/> : <Copy size={13}/>}</button>;
}

function NetworkAsset({ network, address, title, children }) {
    const Icon = network === 'solana' ? Layers3 : Crosshair;
    return <div className="bridge-asset">
        <div className="bridge-asset-header"><Icon className={`bridge-asset-icon ${network}`} size={30}/><div><span className="muted">{title} · {networkName[network]}</span><strong>{assetName[network]}</strong></div></div>
        {children}
        <div className="bridge-asset-wallet"><span>{network === 'solana' ? 'Local demo wallet' : 'Falcon wallet'}</span>{address ? <CopyValue key={address} value={address} label={`${network} wallet`}/> : <span>Wallet locked</span>}</div>
    </div>;
}

function TransferStatus({ transfer, working, wallet, retry, reset }) {
    const { source, stage, amount, record, receipt, sourceSignature, destinationSignature } = transfer;
    const isComplete = stage === 'complete';
    const sourceLocked = isComplete || stage === 'destination-confirming';
    return <div className="bridge-progress" aria-live="polite">
        <h2>{isComplete ? 'Transfer complete' : 'Transfer in progress'}</h2>
        <p>{display(BigInt(amount))} {assetName[source]} → {display(BigInt(amount))} {assetName[destination(source)]}</p>
        <ol className="bridge-steps">
            <li data-done={sourceLocked}><div><strong>Lock on {networkName[source]}</strong><span>{working ? 'Submitting transaction…' : sourceLocked ? 'Finalized' : stage === 'source-confirming' ? 'Waiting for finality' : 'Checking for the source transaction'}</span></div>{sourceSignature && <CopyValue value={sourceSignature} label="source transaction"/>}</li>
            <li data-done={isComplete}><div><strong>Release on {networkName[destination(source)]}</strong><span>{isComplete ? 'Finalized' : sourceLocked ? 'Waiting for finality' : 'Waiting for source lock'}</span></div>{destinationSignature && <CopyValue value={destinationSignature} label="destination transaction"/>}</li>
        </ol>
        <dl className="review-rows">
            <div><dt>Source record</dt><dd><CopyValue value={record} label="source record"/></dd></div>
            {receipt && <div><dt>Destination receipt</dt><dd><CopyValue value={receipt} label="destination receipt"/></dd></div>}
        </dl>
        {isComplete ? <button className="secondary" type="button" onClick={reset}>New transfer <ArrowRight size={15}/></button>
            : stage === 'source-missing' && !working && <button className="secondary" type="button" onClick={retry}>{wallet ? 'Retry source lock' : 'Open Falcon wallet'}</button>}
    </div>;
}

export function Bridge({ app, api, atoms, balance, genesis, wallet, openWallet, refreshWallet, prettyError }) {
    const storageKey = `quantana:bridge:v1:${genesis}`;
    const [transfer, setTransfer] = useState(() => storedTransfer(storageKey));
    const [route, setRoute] = useState(null);
    const [source, setSource] = useState('solana');
    const [input, setInput] = useState('');
    const [review, setReview] = useState(false);
    const [working, setWorking] = useState(false);
    const [error, setError] = useState('');
    const [routeError, setRouteError] = useState('');
    const amount = input ? (() => { try { return atoms(input, BRIDGE_DECIMALS); } catch { return 0n; } })() : 0n;
    const recordRent = BigInt(route?.recordRentAtoms ?? 0);
    // The local Quantana test cluster charges 5,000 atoms for one signature.
    const spendable = balance > recordRent + 5_000n ? (balance - recordRent - 5_000n) / QTA_RATIO : 0n;

    const available = route ? source === 'solana'
        ? minimum(BRIDGE_CAP - BigInt(route.lockedAtoms), minimum(BRIDGE_CAP - BigInt(route.redeemableAtoms), BigInt(route.demoBalanceAtoms)))
        : minimum(BigInt(route.lockedAtoms), minimum(BigInt(route.redeemableAtoms), spendable))
        : 0n;

    function save(next) {
        if (next) localStorage.setItem(storageKey, JSON.stringify(next));
        else localStorage.removeItem(storageKey);
        setTransfer(next);
    }

    useEffect(() => {
        let cancelled = false;
        const update = async () => {
            try {
                const next = await api('/api/bridge');
                if (!cancelled) { setRoute(next); setRouteError(''); }
            } catch (err) {
                if (!cancelled) setRouteError(prettyError(err));
            }
        };
        update();
        const timer = setInterval(update, 5000);
        return () => { cancelled = true; clearInterval(timer); };
    }, []);

    useEffect(() => {
        if (!transfer || transfer.stage === 'complete' || working) return;
        let cancelled = false;
        let timer;
        const poll = async () => {
            try {
                const update = await api('/api/bridge/settle', { source: transfer.source, record: transfer.record });
                if (cancelled) return;
                const next = {
                    ...transfer, ...update,
                    sourceSignature: update.sourceSignature || transfer.sourceSignature,
                    destinationSignature: update.destinationSignature || transfer.destinationSignature,
                };
                if (JSON.stringify(next) !== JSON.stringify(transfer)) save(next);
                if (update.stage === 'complete') {
                    setError('');
                    refreshWallet();
                    return;
                }
                if (update.stage !== 'source-missing') setError('');
            } catch (err) {
                if (!cancelled) setError(prettyError(err));
            }
            if (!cancelled) timer = setTimeout(poll, 1800);
        };
        poll();
        return () => { cancelled = true; clearTimeout(timer); };
    }, [transfer, working]);

    async function submit(draft) {
        if (!wallet) { openWallet(); return; }
        if (working || !app || !route || routeError) return;
        if (draft.wallet !== wallet.address) { setError('Open the Falcon wallet that started this transfer.'); return; }
        setWorking(true); setError('');
        try {
            const program = new PublicKey(route.program);
            const sender = new PublicKey(wallet.address);
            const recipient = new PublicKey(route.testSolanaWallet);
            const nonce = BigInt(draft.nonce);
            const tokens = BigInt(draft.amount);
            const fromSolana = draft.source === 'solana';
            const lock = fromSolana ? null : lockQtaIx(program, new PublicKey(route.quantanaRoute), sender, recipient, tokens, nonce);
            const record = (fromSolana ? outboundAddress(program, new PublicKey(route.solanaRoute), recipient, nonce) : lock.record).toBase58();
            if (draft.record && draft.record !== record) throw new Error('The saved transfer belongs to a different bridge route.');
            const planned = { ...draft, record, stage: 'source-missing' };
            save(planned);
            setReview(false);
            let signature;
            if (fromSolana) {
                const proof = authorize(wallet, bridgeScope(route, wallet.address, draft.amount, draft.nonce));
                const result = await api('/api/bridge/lock-solana', { ...proof, amount: draft.amount, nonce: draft.nonce });
                if (result.record !== record) throw new Error('The bridge returned an unexpected source record.');
                signature = result.signature;
            } else {
                signature = await app.send(wallet, [lock.instruction]);
            }
            save({ ...planned, sourceSignature: signature, stage: 'source-confirming' });
        } catch (err) {
            if (!draft.record && draft.source === 'quantana' && err.mayResign) {
                save(null);
                setReview(false);
            }
            setError(prettyError(err));
        } finally {
            setWorking(false);
        }
    }

    const target = destination(source);
    const address = network => network === 'solana' ? route?.testSolanaWallet : wallet?.address;
    const canReview = Boolean(app && route && !routeError && amount && (wallet ? amount <= available : amount <= BRIDGE_CAP));
    function startReview(event) {
        event.preventDefault();
        if (!wallet) { openWallet(); return; }
        if (canReview) { setReview(true); setError(''); }
    }

    return <section className="bridge-page" aria-labelledby="bridge-title">
        <header className="bridge-heading"><h1 id="bridge-title">Bridge</h1><span>Local test mode</span></header>
        <div className="bridge-layout">
            <section className="panel bridge-main" aria-label="Bridge transfer">
                {transfer ? <TransferStatus transfer={transfer} working={working} wallet={wallet} retry={() => submit(transfer)} reset={() => {
                    setSource(destination(transfer.source)); setInput(''); setError(''); save(null);
                }}/>
                    : review && wallet ? <div className="bridge-review">
                        <h2>Review transfer</h2>
                        <dl className="review-rows">
                            <div><dt>You send</dt><dd>{display(amount)} {assetName[source]} · {networkName[source]}</dd></div>
                            <div><dt>You receive</dt><dd>{display(amount)} {assetName[target]} · {networkName[target]}</dd></div>
                            <div><dt>Recipient</dt><dd>{address(target)}</dd></div>
                            <div><dt>Source fee payer</dt><dd>{address(source)}</dd></div>
                            <div><dt>Bridge fee</dt><dd>0</dd></div>
                        </dl>
                        <p className="muted small">{source === 'solana' ? 'The demo wallet pays Solana fees and rent. Falcon‑512 authorizes the payout to your wallet.' : 'Your Falcon wallet pays Quantana transaction fees and account rent separately.'}</p>
                        <div className="bridge-review-actions"><button className="secondary" type="button" onClick={() => setReview(false)}>Edit</button><button type="button" className="primary" disabled={!canReview || working} onClick={() => submit({
                            wallet: wallet.address, source, amount: amount.toString(),
                            nonce: crypto.getRandomValues(new BigUint64Array(1))[0].toString(),
                        })}>{source === 'solana' ? 'Authorize with Falcon‑512' : 'Sign with Falcon‑512'} <ArrowRight size={16}/></button></div>
                    </div>
                        : <form className="bridge-form" onSubmit={startReview}>
                            <NetworkAsset network={source} address={address(source)} title="From">
                                <label className="amount-box bridge-input"><span>Amount to send</span><strong><input aria-label="Bridge amount" placeholder="0.00" value={input} inputMode="decimal" onChange={event => setInput(event.target.value)}/><span>{assetName[source]}</span></strong></label>
                            </NetworkAsset>
                            <button className="icon-btn bridge-switch" type="button" aria-label="Reverse bridge direction" onClick={() => { setSource(target); setInput(''); setError(''); }}><ArrowDownUp size={18}/></button>
                            <NetworkAsset network={target} address={address(target)} title="To">
                                <div className="bridge-output"><span>You receive</span><strong>{amount ? display(amount) : '0.00'} <small>{assetName[target]}</small></strong></div>
                            </NetworkAsset>
                            <div className="bridge-available"><span>Available for this route</span><strong>{route && (source === 'solana' || wallet) ? `${display(available)} ${assetName[source]}` : '—'}</strong></div>
                            {input && !amount && <p className="error">Enter a positive amount with up to 6 decimal places.</p>}
                            {amount > available && route && wallet && <p className="error">{source === 'quantana' && amount > spendable
                                ? 'Keep enough QTA to pay the network fee and the transfer record deposit.'
                                : 'Amount exceeds the available balance or route reserve.'}</p>}
                            <button className="primary bridge-cta" disabled={wallet ? !canReview : !route || Boolean(routeError)}>{wallet ? 'Review transfer' : 'Open Falcon wallet'} <ArrowRight size={17}/></button>
                        </form>}
                {(error || routeError) && <p className="error" role="alert">{error || routeError}</p>}
            </section>
            <aside className="panel bridge-info" aria-label="Bridge route">
                <h2>Route details</h2>
                <dl className="review-rows">
                    <div><dt>Rate</dt><dd>1 TEST = 1 QTA</dd></div>
                    <div><dt>Test token</dt><dd>Token-2022</dd></div>
                    {route && <div><dt>Test mint</dt><dd><CopyValue value={route.mint} label="test mint"/></dd></div>}
                    <div><dt>Route capacity</dt><dd>{display(BRIDGE_CAP)} QTA</dd></div>
                    <div><dt>Available to redeem</dt><dd>{route ? `${display(minimum(BigInt(route.lockedAtoms), BigInt(route.redeemableAtoms)))} QTA` : '—'}</dd></div>
                </dl>
                <p>TEST uses a pre-funded demo wallet on Solana localnet. Each transfer waits for source finality before the relay releases the destination asset.</p>
                <div className="bridge-auth"><ShieldCheck size={16}/><span>Quantana · Falcon‑512<br/>Solana localnet · Ed25519</span></div>
            </aside>
        </div>
    </section>;
}
