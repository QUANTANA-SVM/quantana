import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, Copy, LockKeyhole, MessageSquare, Plus, Send } from 'lucide-react';
import {
    MAX_MESSAGE_BYTES, decryptMessage, encryptMessage, messagingAddress,
    messagingKeys, readMessageTransaction, signMessageTransaction, toBase64, verifyMessageKey,
} from './message-crypto.mjs';
import { messageApi, messageKeyPath, registerWalletMessages, wipeMessageKeys } from './message-client.mjs';
import './messages.css';

const short = address => `${address.slice(0, 7)}…${address.slice(-5)}`;
const time = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const stageLabel = { pending: 'Awaiting finality', finalized: 'Finalized', expired: 'Expired', failed: 'Failed' };

export function useMessageRegistration(wallet, genesis) {
    const [registration, setRegistration] = useState(null);
    useEffect(() => {
        if (!wallet || !genesis) return;
        const controller = new AbortController();
        let timer;
        let delay = 3_000;

        async function register() {
            try {
                await registerWalletMessages(wallet, genesis, controller.signal);
                if (!controller.signal.aborted) setRegistration({ address: wallet.address, genesis, ready: true });
            } catch {
                if (controller.signal.aborted) return;
                setRegistration({ address: wallet.address, genesis, ready: false });
                timer = setTimeout(register, delay);
                delay = Math.min(delay * 2, 30_000);
            }
        }

        void register();
        return () => { controller.abort(); clearTimeout(timer); };
    }, [wallet, genesis]);

    if (!wallet || registration?.address !== wallet.address || registration.genesis !== genesis) return 'connecting';
    return registration.ready ? 'ready' : 'retrying';
}

async function openEntries(entries, wallet, genesis, cache) {
    const keys = messagingKeys(wallet, genesis);
    try {
        return (await Promise.all(entries.map(async ({ wire, signature, id, stage, acceptedAt }) => {
            try {
                let message = cache.get(signature);
                if (!message || message.wire !== wire) {
                    const packet = readMessageTransaction(wire);
                    if (packet.signature !== signature) return null;
                    const outgoing = packet.sender === wallet.address;
                    const plaintext = await decryptMessage({ genesis, packet, address: wallet.address, keys });
                    message = { wire, plaintext, outgoing, peer: outgoing ? packet.recipient : packet.sender };
                    cache.set(signature, message);
                }
                return { ...message, signature, id, stage, acceptedAt };
            } catch {
                // A malformed or unrelated record is never displayed as a message from another user.
                return null;
            }
        }))).filter(Boolean);
    } finally {
        wipeMessageKeys(keys);
    }
}

export function WalletMessages({ wallet, genesis, rpc, explorer, refreshBalance, registration }) {
    const enabled = registration === 'ready';
    const [records, setRecords] = useState(new Map());
    const [cursor, setCursor] = useState(undefined);
    const [peer, setPeer] = useState('');
    const [target, setTarget] = useState('');
    const [draft, setDraft] = useState('');
    const [error, setError] = useState('');
    const [notice, setNotice] = useState('');
    const [busy, setBusy] = useState(false);
    const [loadingOlder, setLoadingOlder] = useState(false);
    const [retry, setRetry] = useState(false);
    const [submission, setSubmission] = useState('');
    const prepared = useRef(null);
    const cache = useRef(new Map());
    const thread = useRef(null);
    const addressField = useRef(null);
    const composer = useRef(null);
    const counter = new TextEncoder().encode(draft).length;

    async function readPage(before) {
        const path = `/api/messages?wallet=${wallet.address}${before ? `&before=${before}` : ''}`;
        const result = await messageApi(path);
        const entries = await openEntries(result.entries, wallet, genesis, cache.current);
        return { ...result, entries };
    }

    function mergeEntries({ entries }) {
        setRecords(current => new Map([...current, ...entries.map(entry => [entry.signature, entry])]));
    }

    useEffect(() => {
        if (!enabled) return;
        let active = true;
        let refreshing = false;
        async function refresh() {
            if (refreshing) return;
            refreshing = true;
            try {
                const page = await readPage();
                if (active) {
                    mergeEntries(page);
                    setCursor(current => current === undefined ? page.next : current);
                    setNotice(current => current === 'History could not refresh. Retrying…' ? '' : current);
                }
            } catch {
                if (active) setNotice('History could not refresh. Retrying…');
            } finally {
                refreshing = false;
            }
        }
        void refresh();
        const timer = setInterval(refresh, 8_000);
        return () => { active = false; clearInterval(timer); };
    }, [enabled, wallet, genesis]);

    const messages = [...records.values()].sort((a, b) => b.id - a.id);
    const peers = [...new Map(messages.map(record => [record.peer, record.peer])).values()];
    const selected = peer || peers[0] || '';
    const conversation = messages.filter(message => message.peer === selected).reverse();
    const latest = conversation.at(-1)?.signature;
    useEffect(() => {
        const list = thread.current;
        if (list) list.scrollTop = list.scrollHeight;
    }, [selected, latest]);

    function compose(address) {
        setPeer(address);
        setTarget(address);
        setError('');
        setNotice('');
        setDraft('');
    }

    function start(event) {
        event.preventDefault();
        try {
            const address = messagingAddress(target.trim());
            if (address === wallet.address) throw new Error('Enter a different wallet address.');
            compose(address);
            requestAnimationFrame(() => composer.current?.focus());
        } catch (error) {
            setError(error.message);
        }
    }

    async function send(event) {
        event.preventDefault();
        if (busy) return;
        setBusy(true);
        setError('');
        setNotice('');
        try {
            if (!prepared.current) {
                const certificate = await messageApi(messageKeyPath(selected));
                if (!certificate) throw new Error('Ask the recipient to unlock this wallet on Quantana first.');
                const recipientKey = verifyMessageKey(certificate, genesis, selected);
                const keys = messagingKeys(wallet, genesis);
                let memo;
                try {
                    memo = await encryptMessage({ genesis, sender: wallet.address, recipient: selected, message: draft,
                        recipientKey, historyKey: keys.historyKey });
                } finally {
                    wipeMessageKeys(keys);
                }
                const wire = await signMessageTransaction(wallet, await rpc.lifetime(), memo);
                prepared.current = toBase64(wire);
            }
            const { signature } = await messageApi('/api/messages', { wire: prepared.current });
            prepared.current = null;
            setRetry(false);
            setDraft('');
            setSubmission(signature);
            try { mergeEntries(await readPage()); }
            catch { /* The next refresh will retrieve the queued message. */ }
            refreshBalance();
        } catch (error) {
            if (error.status >= 400 && error.status < 500) prepared.current = null;
            setRetry(Boolean(prepared.current));
            setError(prepared.current ? 'Submission could not be confirmed. Retry to check the same transaction.' : error.message);
        } finally {
            setBusy(false);
        }
    }

    async function older() {
        setLoadingOlder(true);
        try {
            const page = await readPage(cursor);
            mergeEntries(page);
            setCursor(page.next);
        } catch {
            setNotice('Older messages could not load. Try again.');
        } finally {
            setLoadingOlder(false);
        }
    }

    return <section className="panel wallet-messages" aria-labelledby="wallet-messages-title">
        <header className="messages-heading">
            <div><h2 id="wallet-messages-title">Messages</h2><p className="muted"><LockKeyhole size={13}/> End-to-end encrypted</p></div>
            <button type="button" className="secondary" onClick={async () => {
                try { await navigator.clipboard.writeText(wallet.address); setNotice('Wallet address copied.'); }
                catch { setNotice(wallet.address); }
            }}><Copy size={14}/> Copy my address</button>
        </header>
        {enabled ? <div className="messages-layout">
            <aside className="messages-inbox" aria-label="Conversations">
                <form className="message-address-form" onSubmit={start}>
                    <label htmlFor="message-recipient">Recipient wallet</label>
                    <div><input id="message-recipient" ref={addressField} placeholder="Paste a Quantana address" autoComplete="off"
                        spellCheck={false} value={target} onChange={event => setTarget(event.target.value)} disabled={busy || retry} required/>
                    <button className="secondary" aria-label="Open conversation" title="Open conversation" disabled={busy || retry}><Plus size={18}/></button></div>
                </form>
                <ul className="message-peers">
                    {peers.map(address => <li key={address}><button type="button" className="mono" title={address} disabled={busy || retry}
                        aria-pressed={selected === address} onClick={() => compose(address)}><MessageSquare size={15}/> {short(address)}</button></li>)}
                </ul>
                {cursor && <button type="button" className="text-button" disabled={loadingOlder} onClick={older}>{loadingOlder ? 'Loading…' : 'Load older messages'}</button>}
            </aside>
            {selected ? <div className="message-conversation">
                <div className="message-peer"><span className="mono" title={selected}>{selected}</span></div>
                <div className="message-thread" ref={thread} role="log" aria-label="Message history">
                    {conversation.length === 0 && <p className="message-placeholder muted">No messages yet.</p>}
                    {conversation.map(message => <article key={message.signature} className={message.outgoing ? 'message-sent' : 'message-received'}>
                        <p>{message.plaintext}</p>
                        <footer><span>{time.format(message.acceptedAt)} · {stageLabel[message.stage]}</span>
                            {message.stage === 'finalized' && <a aria-label="View finalized message transaction" href={`${explorer}/tx/${message.signature}`}><ArrowUpRight size={13}/></a>}
                        </footer>
                    </article>)}
                </div>
                <form className="message-composer" onSubmit={send}>
                    <textarea ref={composer} value={draft} onChange={event => setDraft(event.target.value)} placeholder="Write an encrypted message…"
                        rows={2} maxLength={MAX_MESSAGE_BYTES} aria-label="Message" disabled={busy || retry}/>
                    <div><span className="muted">Network fee applies · {counter}/{MAX_MESSAGE_BYTES} bytes</span>
                        <button className="primary" type="submit" disabled={busy || (!retry && (!draft.trim() || counter > MAX_MESSAGE_BYTES))}>
                            {busy ? 'Submitting…' : retry ? 'Retry submission' : 'Send message'} <Send size={15}/>
                        </button></div>
                </form>
            </div> : <div className="message-placeholder"><MessageSquare size={21}/><p>Start a conversation</p><p className="muted">Paste the recipient’s Quantana wallet address.</p>
                <button className="text-button" type="button" onClick={() => addressField.current?.focus()}>Enter a wallet address</button></div>}
        </div> : <p className="message-placeholder muted" role="status">
            {registration === 'retrying' ? 'Messaging is temporarily unavailable. Retrying…' : 'Opening messages…'}
        </p>}
        {error && <p className="message-feedback" role="alert">{error}</p>}
        {(notice || (submission && !records.has(submission))) && <p className="message-feedback muted" role="status">
            {notice || 'Message submitted. Waiting for network finality.'}
        </p>}
    </section>;
}
