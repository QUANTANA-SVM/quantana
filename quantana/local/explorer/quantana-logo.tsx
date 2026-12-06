type LogoProps = {
    style?: React.CSSProperties;
    variant?: 'gradient' | 'green';
};

export function Logo({ style, variant }: LogoProps) {
    return (
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap', fontWeight: 650, ...style }}>
            <svg width="26" height="26" viewBox="0 0 24 24" fill="none" aria-hidden="true">
                <circle cx="12" cy="12" r="9" stroke={variant === 'green' ? '#ecc2dd' : '#987388'} strokeWidth="1.6" />
                <path d="M12 3v4m9 5h-4m-5 9v-4m-9-5h4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
            </svg>
            <span>Quantana Explorer</span>
        </div>
    );
}
