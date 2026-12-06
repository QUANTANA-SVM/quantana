import React, { useEffect, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, Blocks, Braces, Copy, ShieldCheck } from 'lucide-react';

const integers = new Intl.NumberFormat('en-US');
const decimals = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const timeOf = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC', hourCycle: 'h23' });
const number = (value, formatter = integers) => value == null ? '—' : formatter.format(value);
const explorer = '/explorer';

function useNetwork() {
    const [state, setState] = useState({ snapshot: null, status: 'loading' });
    useEffect(() => {
        const controller = new AbortController();
        let timer;
        async function update() {
            try {
                const response = await fetch('/api/network', { signal: controller.signal });
                if (!response.ok) throw new Error('RPC unavailable');
                const snapshot = await response.json();
                if (!controller.signal.aborted) setState({ snapshot, status: 'available' });
            } catch {
                if (!controller.signal.aborted) setState({ snapshot: null, status: 'unavailable' });
            } finally {
                if (!controller.signal.aborted) timer = setTimeout(update, 10_000);
            }
        }
        update();
        return () => { controller.abort(); clearTimeout(timer); };
    }, []);
    return state;
}

function Metric({ label, value, detail }) {
    return <div className="network-metric"><dt>{label}</dt><dd>{value}</dd><p>{detail}</p></div>;
}

function BlockTable({ blocks }) {
    if (!blocks?.length) return <p className="block-empty">Recent finalized blocks will appear when the RPC supplies block data.</p>;
    return <div className="block-scroll"><table className="block-table"><thead><tr><th>Slot</th><th>Blockhash</th><th>Transactions</th><th>Time (UTC)</th></tr></thead>
        <tbody>{blocks.map(({ slot, hash, time, transactions }) => <tr key={slot}>
            <th scope="row"><a href={`${explorer}/block/${slot}`}>{integers.format(slot)} <ArrowUpRight size={12}/></a></th>
            <td><span title={hash}>{hash.slice(0, 10)}…{hash.slice(-6)}</span></td><td>{integers.format(transactions)}</td>
            <td>{time == null ? '—' : timeOf.format(time * 1000)}</td>
        </tr>)}</tbody>
    </table></div>;
}

export function NetworkLanding({ follow }) {
    const { snapshot, status } = useNetwork();
    const [copied, setCopied] = useState(false);
    const samples = snapshot?.samples ?? [];
    const seconds = samples.reduce((sum, record) => sum + record.seconds, 0);
    const userTps = seconds && samples.every(record => record.userTransactions != null)
        ? samples.reduce((sum, record) => sum + record.userTransactions, 0) / seconds : null;
    const slotCount = samples.reduce((sum, record) => sum + record.slots, 0);
    const health = snapshot ? snapshot.healthy ? 'Testnet online' : 'RPC catching up'
        : status === 'loading' ? 'Connecting to testnet' : 'RPC unavailable';

    return <>
        <section className="network-hero" aria-labelledby="network-title">
            <div className="network-hero-copy">
                <h1 id="network-title">Post-quantum signatures.<br/>Solana-compatible runtime.</h1>
                <p>Quantana is an experimental SVM network with Falcon‑512 wallets, a native QTA coin, and a public testnet.</p>
            </div>
            <div className="network-hero-actions">
                <div className="hero-buttons">
                    <a className="primary" href={explorer}><Blocks size={16}/> Open explorer</a>
                    <a className="primary" href="/board" onClick={follow}><ArrowUpRight size={16}/> Open launchpad</a>
                </div>
                <p className="hero-meta mono">{health} <span aria-hidden="true">|</span> Falcon‑512 <span aria-hidden="true">|</span> QTA</p>
                <a className="hero-jump" href="#network"><span>Network overview</span><ArrowDown size={14}/></a>
            </div>
        </section>
        <div className="network-content">
            <section id="network" aria-labelledby="live-heading">
                <div className="network-heading"><div><h2 id="live-heading">Network activity</h2><p>Finalized chain data and recent RPC performance samples.</p></div>
                    <span className="network-state mono"><i data-live={snapshot?.healthy ?? false}/>{snapshot ? `Updated ${timeOf.format(Date.parse(snapshot.sampledAt))} UTC` : health}</span>
                </div>
                <dl className="network-metrics">
                    <Metric label="Finalized slot" value={number(snapshot?.slot)} detail={`Block height ${number(snapshot?.height)}`}/>
                    <Metric label="User TPS" value={number(userTps, decimals)} detail={seconds ? `${seconds}s sample · excludes votes` : 'Waiting for performance samples'}/>
                    <Metric label="Current validators" value={number(snapshot?.activeValidators)} detail={`${number(snapshot?.validators)} total vote accounts`}/>
                    <Metric label="Average slot time" value={slotCount ? `${number(seconds * 1000 / slotCount)} ms` : '—'} detail="From recent performance samples"/>
                </dl>
                <div className="network-blocks">
                    <div className="network-blocks-head"><h3>Latest finalized blocks</h3><a href={explorer}>Open explorer <ArrowUpRight size={15}/></a></div>
                    <BlockTable blocks={snapshot?.blocks}/>
                </div>
            </section>
            <section id="protocol" aria-labelledby="protocol-heading">
                <div className="network-heading"><div><h2 id="protocol-heading">Protocol</h2><p>Signature verification at the validator, with the standard SVM execution model.</p></div></div>
                <div className="protocol-features">
                    <article><ShieldCheck size={23}/><h3>Falcon‑512 authorization</h3><p>Falcon wallet addresses are 32-byte hashes bound to their public keys. Validators verify Falcon proofs and pass the standard signer flags to programs.</p></article>
                    <article><Braces size={23}/><h3>Agave and SVM</h3><p>Supports sBPF, PDAs, CPI, SPL Token, Token‑2022, and Anchor. Version 1 transactions carry Falcon proofs in a dedicated instruction.</p></article>
                    <article><Blocks size={23}/><h3>Validator cryptography</h3><p>Validator identities, votes, gossip, and transport use Agave’s classical cryptography. The test bridge uses Falcon on Quantana and Ed25519 on its Solana test ledger.</p></article>
                </div>
                <dl className="protocol-data">
                    <div><dt>Native asset</dt><dd>QTA · 9 decimals</dd></div>
                    <div><dt>Runtime version</dt><dd>{snapshot?.version ?? '—'}</dd></div>
                    <div><dt>Finalized transactions</dt><dd>{number(snapshot?.transactionCount)}</dd></div>
                    <div><dt>Genesis hash</dt><dd>{snapshot?.genesis ?? '—'}{snapshot && <button className="icon-btn" type="button" aria-label="Copy genesis hash" onClick={async () => {
                        try { await navigator.clipboard.writeText(snapshot.genesis); setCopied(true); }
                        catch { setCopied(false); }
                    }}><Copy size={14}/></button>}{copied && <span role="status">Copied</span>}</dd></div>
                </dl>
            </section>
            <footer className="network-footer"><a href="/" onClick={follow}>Quantana</a><p className="mono">Experimental testnet <span aria-hidden="true">|</span> QTA has no market value</p><a href="/bridge" onClick={follow}>Bridge <ArrowRight size={14}/></a></footer>
        </div>
    </>;
}
