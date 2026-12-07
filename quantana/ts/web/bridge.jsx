import React, { useEffect, useState } from 'react';
import { ArrowDownUp, ArrowRight, Check, Copy, Layers3, ShieldCheck } from 'lucide-react';
import { Buffer } from 'buffer';
import { PublicKey } from '@solana/web3.js';
import { BRIDGE_DECIMALS, BRIDGE_POLL_MS, QTA_RATIO, QUANTANA_TRANSFER_FEE } from '../bridge-instructions.mjs';
import { addressDepositScope, authorize, bridgeOrderId, bridgeScope } from './proofs.mjs';
import { bridgeDepositInstructions } from './bridge-deposit.mjs';
import quantanaLogo from './quantana-logo.webp';

const TOKEN = 10n ** BigInt(BRIDGE_DECIMALS);
const assetSymbol = 'QUANTANA';
const destination = source => source === 'solana' ? 'quantana' : 'solana';
const minimum = (a, b) => a < b ? a : b;
const short = value => `${value.slice(0, 6)}…${value.slice(-5)}`;
function display(atoms) {
    const whole = (atoms / TOKEN).toLocaleString('en-US');
    const fraction = (atoms % TOKEN).toString().padStart(BRIDGE_DECIMALS, '0').replace(/0+$/, '');
    return fraction ? `${whole}.${fraction}` : whole;
}
const terminal = ['complete', 'failed', 'review', 'expired'];

function validRecipient(value) {
    try { return PublicKey.isOnCurve(new PublicKey(value).toBytes()); }
    catch { return false; }
}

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

function NetworkAsset({ network, networkName, address, title, addressDeposit, children }) {
    return <div className="bridge-asset">
        <div className="bridge-asset-header">
            {network === 'solana' ? <Layers3 className="bridge-asset-icon" size={30} aria-hidden="true"/>
                : <img className="bridge-asset-icon quantana" src={quantanaLogo} width="30" height="30" alt=""/>}
            <div><span className="muted">{title} · {networkName[network]}</span><strong>{assetSymbol}</strong></div>
        </div>
        {children}
        {(!addressDeposit || network === 'quantana') && <div className="bridge-asset-wallet"><span>{network === 'solana' ? 'Local demo wallet' : 'Falcon wallet'}</span>{address ? <CopyValue key={address} value={address} label={`${network} wallet`}/> : <span>Wallet locked</span>}</div>}
    </div>;
}

function TransferStatus({ transfer, networkName, working, wallet, retry, reset }) {
    const { source, stage, amount, record, sourceSignature, destinationSignature, depositWallet, expectedAtoms, expiresAt } = transfer;
    const isComplete = stage === 'complete';
    const stopped = terminal.includes(stage);
    const sourceLocked = isComplete || stage === 'destination-confirming';
    const waiting = stage === 'awaiting-deposit';
    return <div className="bridge-progress" aria-live="polite">
        <h2>{isComplete ? 'Transfer complete' : waiting ? 'Send your deposit' : stage === 'review' ? 'Transfer needs review' : stage === 'expired' ? 'Deposit address expired' : stage === 'failed' ? 'Deposit failed' : 'Transfer in progress'}</h2>
        <p>{display(BigInt(amount))} {assetSymbol} ({networkName[source]}) → {display(BigInt(amount))} {assetSymbol} ({networkName[destination(source)]})</p>
        {waiting && <div className="bridge-deposit">
            <p>Send exactly <strong>{display(BigInt(expectedAtoms))} {assetSymbol}</strong> on {networkName.solana} to this wallet.</p>
            <span className="mono">{depositWallet}</span>
            <CopyValue value={depositWallet} label="deposit wallet"/>
            <p className="muted small">Send early enough for the bridge to verify finality by {new Date(expiresAt).toLocaleTimeString('en-US', { timeZoneName: 'short' })}. The bridge pays the SOL fee to collect your deposit.</p>
        </div>}
        <ol className="bridge-steps">
            <li data-done={sourceLocked}><div><strong>Lock on {networkName[source]}</strong><span>{working ? 'Submitting transaction…' : sourceLocked ? 'Finalized' : waiting ? 'Waiting for your deposit' : stopped ? 'Stopped' : stage === 'source-confirming' ? 'Waiting for finality' : 'Checking for the source transaction'}</span></div>{sourceSignature && <CopyValue value={sourceSignature} label="source transaction"/>}</li>
            <li data-done={isComplete}><div><strong>Release on {networkName[destination(source)]}</strong><span>{isComplete ? 'Finalized' : sourceLocked ? 'Waiting for finality' : 'Waiting for source lock'}</span></div>{destinationSignature && <CopyValue value={destinationSignature} label="destination transaction"/>}</li>
        </ol>
        <dl className="review-rows">
            <div><dt>Transfer ID</dt><dd><CopyValue value={record} label="transfer ID"/></dd></div>
        </dl>
        {stage === 'review' && <p className="muted small">Keep your transfer ID for support while the bridge checks the payout.</p>}
        {stage === 'expired' && <p className="muted small">If you already sent tokens, keep your transfer ID for support.</p>}
        {stopped ? <button className="secondary" type="button" onClick={reset}>New transfer <ArrowRight size={15}/></button>
            : stage === 'source-missing' && !working && <button className="secondary" type="button" onClick={retry}>{wallet ? 'Retry source lock' : 'Open Falcon wallet'}</button>}
    </div>;
}

export function Bridge({ app, api, atoms, balance, genesis, wallet, openWallet, refreshWallet, prettyError }) {
    const storageKey = `quantana:bridge:custody-v1:${genesis}`;
    const [transfer, setTransfer] = useState(() => storedTransfer(storageKey));
    const [route, setRoute] = useState(null);
    const [source, setSource] = useState('solana');
    const [input, setInput] = useState('');
    const [recipientInput, setRecipientInput] = useState('');
    const [review, setReview] = useState(false);
    const [working, setWorking] = useState(false);
    const [error, setError] = useState('');
    const [routeError, setRouteError] = useState('');
    const amount = input ? (() => { try { return atoms(input, BRIDGE_DECIMALS); } catch { return 0n; } })() : 0n;
    const spendable = balance > QUANTANA_TRANSFER_FEE ? (balance - QUANTANA_TRANSFER_FEE) / QTA_RATIO : 0n;
    const awaitingMint = route?.mode === 'awaiting-mint';
    const mainnet = route?.solanaNetwork === 'mainnet';
    const networkName = { solana: mainnet ? 'Solana Mainnet' : 'Solana localnet', quantana: 'Quantana Mainnet' };
    const addressDeposit = Boolean(route?.depositAddresses);
    const fromSolana = source === 'solana';
    const recipient = addressDeposit && !fromSolana ? recipientInput.trim() : null;
    const recipientReady = !addressDeposit || fromSolana || validRecipient(recipient);
    const bridgeFee = addressDeposit && fromSolana ? BigInt(route.depositFeeAtoms) : 0n;
    const minimumAmount = fromSolana ? BigInt(route?.minForwardAtoms ?? '1') : 1n;

    const available = route && !awaitingMint ? fromSolana
        ? BigInt(route.forwardAvailableAtoms ?? '0')
        : minimum(BigInt(route.reverseAvailableAtoms ?? '0'), spendable)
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
        const timer = setInterval(update, BRIDGE_POLL_MS);
        return () => { cancelled = true; clearInterval(timer); };
    }, []);

    useEffect(() => {
        if (awaitingMint || !transfer || terminal.includes(transfer.stage) || working) return;
        let cancelled = false;
        let timer;
        const poll = async () => {
            try {
                const update = await api('/api/bridge/settle', { record: transfer.record });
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
                if (terminal.includes(update.stage)) return;
            } catch (err) {
                if (!cancelled) setError(prettyError(err));
            }
            if (!cancelled) timer = setTimeout(poll, BRIDGE_POLL_MS);
        };
        poll();
        return () => { cancelled = true; clearTimeout(timer); };
    }, [awaitingMint, transfer, working]);

    async function submit(draft) {
        if (!wallet) { openWallet(); return; }
        if (working || !app || !route || routeError) return;
        if (draft.wallet !== wallet.address) { setError('Open the Falcon wallet that started this transfer.'); return; }
        setWorking(true); setError('');
        try {
            const fromSolana = draft.source === 'solana';
            const scope = draft.addressDeposit
                ? addressDepositScope(route, wallet.address, draft.amount, draft.nonce)
                : bridgeScope(route, draft.source, wallet.address, draft.amount, draft.nonce, draft.recipient);
            const record = bridgeOrderId(scope);
            if (draft.record && draft.record !== record) throw new Error('The saved transfer belongs to a different bridge route.');
            const planned = { ...draft, record, stage: 'source-missing' };
            if (!fromSolana && !planned.wire) {
                const deposit = bridgeDepositInstructions(wallet.address, route.quantanaVault, draft.amount, record);
                const signed = await app.prepare(wallet, deposit);
                planned.wire = Buffer.from(signed.wire).toString('base64');
            }
            save(planned);
            setReview(false);
            const proof = authorize(wallet, scope);
            const endpoint = draft.addressDeposit ? 'open-deposit' : fromSolana ? 'lock-solana' : 'lock-quantana';
            const result = await api(`/api/bridge/${endpoint}`,
                { ...proof, amount: draft.amount, nonce: draft.nonce, wire: planned.wire, recipient: draft.recipient });
            if (result.record !== record) throw new Error('The bridge returned an unexpected transfer ID.');
            const { wire, ...stored } = planned;
            save({ ...stored, ...result });
        } catch (err) {
            setError(prettyError(err));
        } finally {
            setWorking(false);
        }
    }

    const target = destination(source);
    const address = network => network === 'solana' ? addressDeposit ? recipient : route?.testSolanaWallet : wallet?.address;
    const canReview = Boolean(app && route && !routeError && recipientReady && amount >= minimumAmount && amount <= available);
    function startReview(event) {
        event.preventDefault();
        if (!wallet) { openWallet(); return; }
        if (canReview) { setReview(true); setError(''); }
    }

    if (awaitingMint) return <section className="bridge-page" aria-labelledby="bridge-title">
        <header className="bridge-heading"><h1 id="bridge-title">Bridge</h1></header>
        <div className="panel bridge-main">
            <h2>Solana ↔ Quantana</h2>
            <p className="muted small">Deposits and withdrawals open once the Solana mint is configured.</p>
            <dl className="review-rows">
                <div><dt>Maximum route capacity</dt><dd>{display(BigInt(route.capacityAtoms))} QUANTANA</dd></div>
                <div><dt>Rate</dt><dd>1:1</dd></div>
                <div><dt>Solana token</dt><dd>{assetSymbol}</dd></div>
                <div><dt>Solana mint</dt><dd>Awaiting configuration</dd></div>
                {route.depositWindowSeconds && <div><dt>Deposit window</dt><dd>{route.depositWindowSeconds / 60} minutes</dd></div>}
            </dl>
        </div>
    </section>;

    return <section className="bridge-page" aria-labelledby="bridge-title">
        <header className="bridge-heading"><h1 id="bridge-title">Bridge</h1>{route && !mainnet && <span>Local test mode</span>}</header>
        <div className="bridge-layout">
            <section className="panel bridge-main" aria-label="Bridge transfer">
                {transfer ? <TransferStatus transfer={transfer} networkName={networkName} working={working} wallet={wallet} retry={() => submit(transfer)} reset={() => {
                    setSource(destination(transfer.source)); setInput(''); setError(''); save(null);
                }}/>
                    : review && wallet ? <div className="bridge-review">
                        <h2>Review transfer</h2>
                        <dl className="review-rows">
                            <div><dt>You send</dt><dd>{display(amount + bridgeFee)} {assetSymbol} · {networkName[source]}</dd></div>
                            <div><dt>You receive</dt><dd>{display(amount)} {assetSymbol} · {networkName[target]}</dd></div>
                            <div><dt>Recipient</dt><dd>{address(target)}</dd></div>
                            {(!fromSolana || !addressDeposit || route.solanaFeePayer) && <div><dt>{fromSolana && addressDeposit ? 'Deposit collection fee payer' : 'Source fee payer'}</dt><dd>{fromSolana ? route.solanaFeePayer ?? address(source) : address(source)}</dd></div>}
                            <div><dt>Bridge fee</dt><dd>{display(bridgeFee)} {assetSymbol}</dd></div>
                        </dl>
                        <p className="muted small">{fromSolana ? addressDeposit ? `Falcon‑512 authorizes a deposit address for this transfer. Send your tokens from a wallet on ${networkName.solana}.` : 'Falcon‑512 authorizes the QUANTANA payout after the Solana deposit finalizes.' : 'Your Falcon wallet signs the native QUANTANA deposit and pays the Quantana network fee.'}</p>
                        <div className="bridge-review-actions"><button className="secondary" type="button" onClick={() => setReview(false)}>Edit</button><button type="button" className="primary" disabled={!canReview || working} onClick={() => submit({
                            wallet: wallet.address, source, amount: amount.toString(), addressDeposit: addressDeposit && fromSolana, recipient,
                            nonce: crypto.getRandomValues(new BigUint64Array(1))[0].toString(),
                        })}>{source === 'solana' ? 'Authorize with Falcon‑512' : 'Sign with Falcon‑512'} <ArrowRight size={16}/></button></div>
                    </div>
                        : <form className="bridge-form" onSubmit={startReview}>
                            <NetworkAsset network={source} networkName={networkName} address={address(source)} title="From" addressDeposit={addressDeposit}>
                                <label className="amount-box bridge-input"><span>{bridgeFee ? 'Amount before bridge fee' : 'Amount to send'}</span><strong><input aria-label="Bridge amount" placeholder="0.00" value={input} inputMode="decimal" onChange={event => setInput(event.target.value)}/><span>{assetSymbol}</span></strong></label>
                            </NetworkAsset>
                            <button className="icon-btn bridge-switch" type="button" aria-label="Reverse bridge direction" onClick={() => { setSource(target); setInput(''); setError(''); }}><ArrowDownUp size={18}/></button>
                            <NetworkAsset network={target} networkName={networkName} address={address(target)} title="To" addressDeposit={addressDeposit}>
                                <div className="bridge-output"><span>You receive</span><strong>{amount ? display(amount) : '0.00'} <small>{assetSymbol}</small></strong></div>
                                {addressDeposit && !fromSolana && <label className="bridge-recipient">
                                    <span>Solana recipient wallet</span>
                                    <input className="mono" value={recipientInput} onChange={event => setRecipientInput(event.target.value)}
                                        placeholder="Paste a Solana address" autoCapitalize="none" autoComplete="off" spellCheck={false} maxLength={44}/>
                                </label>}
                            </NetworkAsset>
                            {recipientInput && !recipientReady && <p className="error">Enter a valid Solana wallet address.</p>}
                            <div className="bridge-available"><span>Available for this route</span><strong>{route && (source === 'solana' || wallet) ? `${display(available)} ${assetSymbol}` : '—'}</strong></div>
                            {input && !amount && <p className="error">Enter a positive amount with up to 6 decimal places.</p>}
                            {amount > 0n && amount < minimumAmount && <p className="error">Minimum deposit: {display(minimumAmount)} {assetSymbol}.</p>}
                            {amount > available && route && wallet && <p className="error">{source === 'quantana' && amount > spendable
                                ? 'Keep enough QUANTANA to pay the network fee.'
                                : 'Amount exceeds the available balance or route reserve.'}</p>}
                            <button className="primary bridge-cta" disabled={wallet ? !canReview : !route || Boolean(routeError)}>{wallet ? 'Review transfer' : 'Open Falcon wallet'} <ArrowRight size={17}/></button>
                        </form>}
                {(error || routeError) && <p className="error" role="alert">{error || routeError}</p>}
            </section>
            <aside className="panel bridge-info" aria-label="Bridge route">
                <h2>Route details</h2>
                <dl className="review-rows">
                    <div><dt>Rate</dt><dd>1:1</dd></div>
                    {route?.minForwardAtoms && <div><dt>Minimum Solana deposit</dt><dd>{display(BigInt(route.minForwardAtoms))} {assetSymbol}</dd></div>}
                    <div><dt>Token program</dt><dd>{route?.solanaTokenProgram === 'TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA' ? 'SPL Token' : 'Token-2022'}</dd></div>
                    {route && <div><dt>{networkName.solana} mint</dt><dd><CopyValue value={route.mint} label="Solana mint"/></dd></div>}
                    <div><dt>Route capacity</dt><dd>{route?.capacityAtoms ? `${display(BigInt(route.capacityAtoms))} QUANTANA` : '—'}</dd></div>
                    <div><dt>Available to receive</dt><dd>{route?.forwardAvailableAtoms ? `${display(BigInt(route.forwardAvailableAtoms))} QUANTANA` : '—'}</dd></div>
                    <div><dt>Available to redeem</dt><dd>{route?.reverseAvailableAtoms ? `${display(BigInt(route.reverseAvailableAtoms))} ${assetSymbol}` : '—'}</dd></div>
                </dl>
                <p>The Quantana backend holds both reserves. It waits for the source transaction to finalize before paying out QUANTANA on the destination network.</p>
                <div className="bridge-auth"><ShieldCheck size={16}/><span>Quantana · Falcon‑512<br/>{networkName.solana} · Ed25519</span></div>
            </aside>
        </div>
    </section>;
}
