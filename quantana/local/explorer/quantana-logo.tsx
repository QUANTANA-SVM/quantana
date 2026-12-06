import mark from '@img/logos-solana/quantana-mark.png';
import Image from 'next/image';

type LogoProps = {
    style?: React.CSSProperties;
    variant?: 'gradient' | 'green';
};

export function Logo({ style }: LogoProps) {
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap', fontWeight: 650, color: '#fff5ee', ...style }}>
            <Image src={mark} width={30} height={30} style={{ flexShrink: 0 }} alt="" unoptimized />
            <span>Quantana Explorer</span>
        </div>
    );
}
