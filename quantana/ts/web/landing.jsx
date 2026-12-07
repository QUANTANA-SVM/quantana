import React, { useEffect, useRef, useState } from 'react';
import { ArrowDown, ArrowRight, ArrowUpRight, Copy } from 'lucide-react';
import { createHeroLight } from './hero-light.mjs';
import { mountProtocolScene } from './protocol-scene.mjs';
import specimenImage from './landing-art/falcon-specimen.webp';
import { Ecosystem } from './ecosystem.jsx';

const integers = new Intl.NumberFormat('en-US');
const decimals = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });
const timeOf = new Intl.DateTimeFormat('en-US', { hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC', hourCycle: 'h23' });
const number = (value, formatter = integers) => value == null ? '—' : formatter.format(value);

function HeroSpecimen() {
    const figureRef = useRef(null);
    const canvasRef = useRef(null);
    const imageRef = useRef(null);
    useEffect(() => {
        const figure = figureRef.current;
        const canvas = canvasRef.current;
        const image = imageRef.current;
        const hero = figure.closest('.network-hero');
        const renderer = createHeroLight(canvas);
        const reduced = window.matchMedia('(prefers-reduced-motion: reduce)');
        const events = new AbortController();
        const passive = { passive: true, signal: events.signal };
        let frame = null;
        let visible = true;
        let x = 0, y = 0, scroll = 0;
        let targetX = 0, targetY = 0, targetScroll = 0;

        function paint() {
            renderer?.draw(x, y, scroll);
            image.style.transform = `translate3d(${x * 9}px, ${y * 7 - scroll * 22}px, 0)`;
        }

        function tick() {
            frame = null;
            x += (targetX - x) * 0.16;
            y += (targetY - y) * 0.16;
            scroll += (targetScroll - scroll) * 0.16;
            if (Math.abs(targetX - x) + Math.abs(targetY - y) + Math.abs(targetScroll - scroll) > 0.002) {
                requestFrame();
            } else {
                [x, y, scroll] = [targetX, targetY, targetScroll];
            }
            paint();
        }

        function requestFrame() {
            if (frame === null && visible && !document.hidden && !reduced.matches && !navigator.connection?.saveData) {
                frame = requestAnimationFrame(tick);
            }
        }

        function updateScroll() {
            if (!visible || reduced.matches || navigator.connection?.saveData) return;
            const { top, height } = hero.getBoundingClientRect();
            targetScroll = Math.min(1, Math.max(0, -top / height));
            requestFrame();
        }

        function resize() {
            if (!renderer) return;
            const { width, height } = figure.getBoundingClientRect();
            if (!width || !height) return;
            renderer.resize(width, height, Math.min(window.devicePixelRatio || 1, 1.5));
            renderer.draw(x, y, scroll);
        }

        function followPointer(event) {
            if (event.pointerType !== 'mouse' || reduced.matches) return;
            const { left, top, width, height } = hero.getBoundingClientRect();
            targetX = (event.clientX - left) / width * 2 - 1;
            targetY = (event.clientY - top) / height * 2 - 1;
            requestFrame();
        }

        function synchronize() {
            if (!visible || document.hidden || reduced.matches) {
                cancelAnimationFrame(frame);
                frame = null;
                if (reduced.matches) {
                    x = y = scroll = targetX = targetY = targetScroll = 0;
                    paint();
                }
            } else {
                updateScroll();
            }
        }

        const viewport = 'IntersectionObserver' in window ? new IntersectionObserver(([entry]) => {
            visible = entry.isIntersecting;
            synchronize();
        }) : null;
        const bounds = 'ResizeObserver' in window ? new ResizeObserver(resize) : null;
        viewport?.observe(figure);
        bounds?.observe(figure);
        hero.addEventListener('pointermove', followPointer, passive);
        hero.addEventListener('pointerleave', () => { targetX = targetY = 0; requestFrame(); }, passive);
        window.addEventListener('scroll', updateScroll, passive);
        window.addEventListener('resize', resize, passive);
        document.addEventListener('visibilitychange', synchronize, passive);
        reduced.addEventListener('change', synchronize, passive);
        resize();
        return () => {
            cancelAnimationFrame(frame);
            events.abort();
            viewport?.disconnect();
            bounds?.disconnect();
        };
    }, []);

    return <figure className="network-specimen" ref={figureRef}>
        <div className="specimen-image" ref={imageRef}>
            <img src={specimenImage} alt="" width="1440" height="960" fetchPriority="high"/>
        </div>
        <div className="specimen-grid" aria-hidden="true"/>
        <canvas ref={canvasRef} className="network-hero-canvas" aria-hidden="true"/>
        <figcaption className="specimen-caption mono">Falcon verification <code>Verify(pk, digest, σ)</code></figcaption>
    </figure>;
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
    return <div className="network-metric" data-reveal=""><dt>{label}</dt><dd>{value}</dd><dd className="metric-detail">{detail}</dd></div>;
}

function BlockTable({ blocks, explorer }) {
    if (!blocks?.length) return <p className="block-empty">Recent finalized blocks will appear when the RPC supplies block data.</p>;
    return <div className="block-scroll" role="region" aria-label="Latest finalized blocks" tabIndex={0}><table className="block-table"><thead><tr><th>Slot</th><th>Blockhash</th><th>Transactions</th><th>Time (UTC)</th></tr></thead>
        <tbody>{blocks.map(({ slot, hash, time, transactions }) => <tr key={slot}>
            <th scope="row"><a href={`${explorer}/block/${slot}`}>{integers.format(slot)} <ArrowUpRight size={12}/></a></th>
            <td><span title={hash}>{hash.slice(0, 10)}…{hash.slice(-6)}</span></td><td>{integers.format(transactions)}</td>
            <td>{time == null ? '—' : timeOf.format(time * 1000)}</td>
        </tr>)}</tbody>
    </table></div>;
}

const protocolNotations = {
    falcon: ['SHA-256(tag ∥ pk)', '|pk| = 897 B', '|σ| = 666 B'],
    svm: ['Verify(pk, digest, σ)', 'is_signer = true', 'exec(program, accounts)'],
    backdrop: ['Verify(pk, digest, σ)', 'SHA-256(tag ∥ pk)'],
};

function ProtocolField({ kind }) {
    return <div className="protocol-field">
        {protocolNotations[kind].map(notation => <code key={notation}>{notation}</code>)}
        <span className="protocol-cube"><i/><i/><i/><i/><i/><i/></span>
        <span className="protocol-rings"><i/><i/><i/></span>
        <span className="protocol-far-light"/><span className="protocol-far-light"/>
    </div>;
}

function ProtocolIllustration({ kind, label, steps }) {
    const canvas = useRef(null);
    useEffect(() => mountProtocolScene(canvas.current, kind), [kind]);
    return <figure className={`protocol-illustration protocol-illustration-${kind}`}>
        <div className="protocol-scene" aria-hidden="true">
            <ProtocolField kind={kind}/>
            <canvas ref={canvas} data-protocol-scene={kind}/>
        </div>
        <figcaption className="protocol-flow">
            <ol aria-label={label}>{steps.map((step, index) => <li key={index}>
                {index > 0 && <ArrowRight size={13} aria-hidden="true"/>}
                <span>{step}</span>
            </li>)}</ol>
        </figcaption>
    </figure>;
}

function ProtocolFeatures() {
    return <div className="protocol-features">
        <article className="protocol-card protocol-card-falcon" data-reveal="">
            <div className="protocol-copy">
                <h3>Falcon‑512 authorization</h3>
                <p>The wallet derives its 32‑byte address by hashing a domain tag and its Falcon public key. Quantana accepts off-curve results.</p>
                <dl className="protocol-sizes">
                    <div><dt>Public key</dt><dd>897 B</dd></div>
                    <div><dt>Padded signature</dt><dd>666 B</dd></div>
                </dl>
            </div>
            <ProtocolIllustration kind="falcon" label="Address derivation"
                steps={['Domain ∥ public key', <code>SHA-256</code>, '32-byte address']}/>
        </article>
        <article className="protocol-card protocol-card-svm" data-reveal="">
            <div className="protocol-copy">
                <h3>Agave and SVM</h3>
                <p>Validators verify Falcon proofs before execution. SVM programs receive standard signer flags, so Anchor and SPL programs keep their usual account semantics.</p>
                <ul className="runtime-preview" aria-label="Supported capabilities">
                    <li>sBPF</li><li>PDA</li><li>CPI</li><li>Token‑2022</li>
                </ul>
            </div>
            <ProtocolIllustration kind="svm" label="Transaction execution"
                steps={['Falcon verification', <code>is_signer</code>, 'SVM program']}/>
        </article>
        <article className="protocol-card protocol-card-validator" data-reveal="">
            <h3>Validator cryptography</h3>
            <p>Validator identities and votes use Ed25519. Gossip and transport use classical cryptography.</p>
        </article>
    </div>;
}

export function NetworkLanding({ follow, links, validatorRewards, openWallet, walletReady, wallet }) {
    const { explorer } = links;
    const { snapshot, status } = useNetwork();
    const [copied, setCopied] = useState(false);
    const content = useRef(null);
    const initialAnchor = useRef(window.location.hash);
    useLandingReveals(content);
    useEffect(() => {
        if (status === 'loading') return;
        const anchor = initialAnchor.current;
        initialAnchor.current = '';
        if (anchor === window.location.hash && ['#protocol', '#network', '#ecosystem'].includes(anchor)) {
            content.current?.querySelector(anchor)?.scrollIntoView();
        }
    }, [status]);
    const samples = snapshot?.samples ?? [];
    const seconds = samples.reduce((sum, record) => sum + record.seconds, 0);
    const userTps = seconds && samples.every(record => record.userTransactions != null)
        ? samples.reduce((sum, record) => sum + record.userTransactions, 0) / seconds : null;
    const slotCount = samples.reduce((sum, record) => sum + record.slots, 0);
    const health = snapshot ? snapshot.healthy ? 'Mainnet online' : 'RPC catching up'
        : status === 'loading' ? 'Connecting to Mainnet' : 'RPC unavailable';

    return <>
        <section className="network-hero" aria-labelledby="network-title">
            <div className="network-hero-inner">
                <div className="network-hero-copy">
                    <p className="network-state hero-status mono"><i data-live={snapshot?.healthy ?? false}/>{health}</p>
                    <h1 id="network-title">Post-quantum<br/>signatures.</h1>
                    <p className="hero-summary">Quantana is a Solana-compatible chain with Falcon‑512 wallets and native QUANTANA.</p>
                    <div className="hero-buttons">
                        {wallet ? <a className="primary" href={links.wallet} onClick={follow}>Open wallet <ArrowRight size={16}/></a>
                            : <button className="primary" type="button" disabled={!walletReady} onClick={openWallet}>Open wallet <ArrowRight size={16}/></button>}
                        <a className="hero-link" href={links.launchpad} onClick={follow}>Launchpad <ArrowRight size={15}/></a>
                    </div>
                </div>
                <HeroSpecimen/>
            </div>
            <a className="hero-jump mono" href="#network">Network activity <ArrowDown size={15}/></a>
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
                    <BlockTable blocks={snapshot?.blocks} explorer={explorer}/>
                </div>
            </section>
            <section id="protocol" aria-labelledby="protocol-heading">
                <div className="protocol-backdrop" aria-hidden="true"><ProtocolField kind="backdrop"/></div>
                <div className="network-heading" data-reveal=""><div><h2 id="protocol-heading">Protocol</h2><p>Signature verification at the validator, with the standard SVM execution model.</p></div></div>
                <ProtocolFeatures/>
                <dl className="protocol-data" data-reveal="">
                    <div><dt>Native asset</dt><dd>QUANTANA · 9 decimals</dd></div>
                    <div><dt>Runtime version</dt><dd>{snapshot?.version ?? '—'}</dd></div>
                    <div><dt>Finalized transactions</dt><dd>{number(snapshot?.transactionCount)}</dd></div>
                    <div><dt>Genesis hash</dt><dd>{snapshot?.genesis ?? '—'}{snapshot && <button className="icon-btn" type="button" aria-label="Copy genesis hash" onClick={async () => {
                        try { await navigator.clipboard.writeText(snapshot.genesis); setCopied(true); }
                        catch { setCopied(false); }
                    }}><Copy size={14}/></button>}{copied && <span role="status">Copied</span>}</dd></div>
                </dl>
            </section>
            <Ecosystem links={links} follow={follow} supplyAtoms={snapshot?.supplyAtoms} validatorRewards={validatorRewards}/>
            <footer className="network-footer"><a href={links.home} onClick={follow}>Quantana</a><p className="mono">Quantana Mainnet</p><a href={links.bridge} onClick={follow}>Bridge <ArrowRight size={14}/></a></footer>
        </div>
    </>;
}
