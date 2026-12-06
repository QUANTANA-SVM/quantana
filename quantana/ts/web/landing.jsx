import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, Blocks, Braces, Copy, ShieldCheck } from 'lucide-react';
import heroMotion from './landing-art/network-hero-motion.mp4';

const integers = new Intl.NumberFormat('en-US');
const decimals = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const timeOf = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC', hourCycle: 'h23' });
const number = (value, formatter = integers) => value == null ? '—' : formatter.format(value);
const explorer = '/explorer';

function HeroLight() {
    const ref = useRef(null);
    useEffect(() => {
        const video = ref.current;
        const hero = video.parentElement;
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
        let visible = !('IntersectionObserver' in window);

        function synchronize() {
            if (reduced.matches || navigator.connection?.saveData) {
                video.pause();
                delete video.dataset.playing;
                if (video.hasAttribute('src')) {
                    video.removeAttribute('src');
                    video.load();
                }
            } else if (visible && !video.ended) {
                if (!video.hasAttribute('src')) video.src = heroMotion;
                video.play().catch(() => {});
            } else {
                video.pause();
            }
        }

        function followPointer(event) {
            if (event.pointerType !== 'mouse' || reduced.matches) return;
            const rect = hero.getBoundingClientRect();
            video.style.setProperty('--light-x', `${(event.clientX - rect.left - rect.width / 2) * 0.024}px`);
            video.style.setProperty('--light-y', `${(event.clientY - rect.top - rect.height / 2) * 0.024}px`);
        }
        function centerLight() {
            video.style.removeProperty('--light-x');
            video.style.removeProperty('--light-y');
        }

        const observer = 'IntersectionObserver' in window ? new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            synchronize();
        }) : null;
        observer?.observe(hero);
        hero.addEventListener('pointermove', followPointer, { passive: true });
        hero.addEventListener('pointerleave', centerLight);
        reduced.addEventListener('change', synchronize);
        synchronize();
        return () => {
            video.pause();
            observer?.disconnect();
            hero.removeEventListener('pointermove', followPointer);
            hero.removeEventListener('pointerleave', centerLight);
            reduced.removeEventListener('change', synchronize);
        };
    }, []);

    return <video ref={ref} className="network-hero-video" aria-hidden="true" muted playsInline preload="none"
        disablePictureInPicture onPlaying={event => { event.currentTarget.dataset.playing = ''; }}
        onError={event => { delete event.currentTarget.dataset.playing; }}/>;
}

function useLandingReveals(content) {
    useEffect(() => {
        const root = content.current;
        if (!('IntersectionObserver' in window)) return;
        const observer = new IntersectionObserver(entries => {
            for (const entry of entries) {
                if (!entry.isIntersecting) continue;
                entry.target.dataset.revealed = '';
                observer.unobserve(entry.target);
            }
        }, { rootMargin: '0px 0px -24px', threshold: 0.08 });
        for (const block of root.querySelectorAll('[data-reveal]')) observer.observe(block);
        root.dataset.motionReady = '';
        return () => {
            delete root.dataset.motionReady;
            observer.disconnect();
        };
    }, [content]);
}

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
    return <div className="network-metric" data-reveal=""><dt>{label}</dt><dd>{value}</dd><p>{detail}</p></div>;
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

function ProtocolFeatures() {
    return <div className="protocol-features">
        <article className="protocol-card protocol-card-falcon" data-reveal="">
            <header><span className="protocol-icon"><ShieldCheck size={23}/></span><h3>Falcon‑512 authorization</h3></header>
            <p>A 32-byte hash binds the account to its public key. Validators verify Falcon proofs and pass standard signer flags to programs.</p>
            <dl className="protocol-visual proof-preview">
                <div><dt>Public key</dt><dd>897 B</dd></div>
                <div><dt>Padded signature</dt><dd>666 B</dd></div>
            </dl>
        </article>
        <article className="protocol-card protocol-card-svm" data-reveal="">
            <header><span className="protocol-icon"><Braces size={23}/></span><h3>Agave and SVM</h3></header>
            <p>Run Anchor programs and SPL tokens. Version 1 transactions carry Falcon proofs in a dedicated instruction.</p>
            <div className="protocol-visual">
                <ul className="runtime-preview">
                    <li>sBPF execution</li><li>Program-derived addresses</li><li>Cross-program invocation</li><li>Token‑2022</li>
                </ul>
            </div>
        </article>
        <article className="protocol-card protocol-card-validator" data-reveal="">
            <header><span className="protocol-icon"><Blocks size={23}/></span><h3>Validator cryptography</h3></header>
            <p>Validator identities, votes, gossip, and transport use classical cryptography. The test bridge uses Falcon on Quantana and Ed25519 on Solana.</p>
            <div className="protocol-visual consensus-preview" aria-hidden="true">
                <div className="consensus-track"><span/><span/><span/></div>
                <div className="consensus-block"><Blocks size={24}/></div>
            </div>
        </article>
    </div>;
}

export function NetworkLanding({ follow }) {
    const { snapshot, status } = useNetwork();
    const [copied, setCopied] = useState(false);
    const content = useRef(null);
    useLandingReveals(content);
    const samples = snapshot?.samples ?? [];
    const seconds = samples.reduce((sum, record) => sum + record.seconds, 0);
    const userTps = seconds && samples.every(record => record.userTransactions != null)
        ? samples.reduce((sum, record) => sum + record.userTransactions, 0) / seconds : null;
    const slotCount = samples.reduce((sum, record) => sum + record.slots, 0);
    const health = snapshot ? snapshot.healthy ? 'Testnet online' : 'RPC catching up'
        : status === 'loading' ? 'Connecting to testnet' : 'RPC unavailable';

    return <>
        <section className="network-hero" aria-labelledby="network-title">
            <HeroLight/>
            <div className="network-hero-copy">
                <h1 id="network-title">Post-quantum.<br/>Built on SVM.</h1>
                <p>Quantana is a Solana-compatible testnet with Falcon‑512 wallets and a native QTA coin.</p>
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
        <div className="network-content" ref={content}>
            <section id="network" aria-labelledby="live-heading">
                <div className="network-heading" data-reveal=""><div><h2 id="live-heading">Network activity</h2><p>Finalized chain data and recent RPC performance samples.</p></div>
                    <span className="network-state mono"><i data-live={snapshot?.healthy ?? false}/>{snapshot ? `Updated ${timeOf.format(Date.parse(snapshot.sampledAt))} UTC` : health}</span>
                </div>
                <dl className="network-metrics">
                    <Metric label="Finalized slot" value={number(snapshot?.slot)} detail={`Block height ${number(snapshot?.height)}`}/>
                    <Metric label="User TPS" value={number(userTps, decimals)} detail={seconds ? `${seconds}s sample · excludes votes` : 'Waiting for performance samples'}/>
                    <Metric label="Current validators" value={number(snapshot?.activeValidators)} detail={`${number(snapshot?.validators)} total vote accounts`}/>
                    <Metric label="Average slot time" value={slotCount ? `${number(Math.round(seconds * 1000 / slotCount))} ms` : '—'} detail="From recent performance samples"/>
                </dl>
                <div className="network-blocks" data-reveal="">
                    <div className="network-blocks-head"><h3>Latest finalized blocks</h3><a href={explorer}>Open explorer <ArrowUpRight size={15}/></a></div>
                    <BlockTable blocks={snapshot?.blocks}/>
                </div>
            </section>
            <section id="protocol" aria-labelledby="protocol-heading">
                <div className="network-heading" data-reveal=""><div><h2 id="protocol-heading">Protocol</h2><p>Signature verification at the validator, with the standard SVM execution model.</p></div></div>
                <ProtocolFeatures/>
                <dl className="protocol-data" data-reveal="">
                    <div><dt>Native asset</dt><dd>QTA · 9 decimals</dd></div>
                    <div><dt>Runtime version</dt><dd>{snapshot?.version ?? '—'}</dd></div>
                    <div><dt>Finalized transactions</dt><dd>{number(snapshot?.transactionCount)}</dd></div>
                    <div><dt>Genesis hash</dt><dd>{snapshot?.genesis ?? '—'}{snapshot && <button className="icon-btn" type="button" aria-label="Copy genesis hash" onClick={async () => {
                        try { await navigator.clipboard.writeText(snapshot.genesis); setCopied(true); }
                        catch { setCopied(false); }
                    }}><Copy size={14}/></button>}{copied && <span role="status">Copied</span>}</dd></div>
                </dl>
            </section>
            <footer className="network-footer"><a href="/" onClick={follow}>Quantana</a><p className="mono">Experimental testnet <span aria-hidden="true">|</span> QTA has no market value</p><a href="/bridge" onClick={follow}>Test bridge <ArrowRight size={14}/></a></footer>
        </div>
    </>;
}
