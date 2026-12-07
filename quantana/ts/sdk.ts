import { Buffer } from 'buffer';
import { sha256, sha512 } from '@noble/hashes/sha2.js';
import { hkdf } from '@noble/hashes/hkdf.js';
import { falcon512padded } from '@noble/post-quantum/falcon.js';
import {
    type Address,
    type Blockhash,
    type Instruction,
    appendTransactionMessageInstructions,
    compileTransactionMessage,
    createTransactionMessage,
    getAddressDecoder,
    getBase58Decoder,
    getCompiledTransactionMessageDecoder,
    getCompiledTransactionMessageEncoder,
    isOffCurveAddress,
    setTransactionMessageComputeUnitLimit,
    setTransactionMessageFeePayer,
    setTransactionMessageLifetimeUsingBlockhash,
    setTransactionMessageLoadedAccountsDataSizeLimit,
} from '@solana/kit';

const ADDRESS_DOMAIN = 'quantana:falcon512:address:v1';
const SIGNING_DOMAIN = 'quantana:falcon512:transaction:v1';
const COMMITMENT_DOMAIN = 'quantana:falcon512:proof:v1';
const RECOVERY_DOMAIN = 'quantana:falcon512:recovery:v1';
const KEY_FORMAT = 'quantana-falcon-padded-512-v1';
const MAGIC = Buffer.from('QF01');
const PUBLIC_KEY_BYTES = 897;
const PROOF_BYTES = 666;
const RECORD_BYTES = 1 + PUBLIC_KEY_BYTES + PROOF_BYTES;
const MAX_WIRE_BYTES = 4096;

export const AUTHORIZATION_PROGRAM = getAddressDecoder().decode(
    sha256(Buffer.from('quantana:falcon512:authorization-program:v1')),
);

type Keys = ReturnType<typeof falcon512padded.keygen>;
export type WalletFile = { format: string; public_key: number[]; secret_key: number[] };
export type Lifetime = { blockhash: Blockhash; lastValidBlockHeight: number };
export type ClassicalSigner = {
    address: Address;
    sign(message: Uint8Array): Promise<Uint8Array>;
};

export function addressFromFalconKey(publicKey: Uint8Array): Address | null {
    if (publicKey.length !== PUBLIC_KEY_BYTES) throw new Error('Invalid Falcon public key length');
    const address = getAddressDecoder().decode(
        sha256.create().update(Buffer.from(ADDRESS_DOMAIN)).update(publicKey).digest(),
    );
    return isOffCurveAddress(address) ? address : null;
}

function keyBytes(values: number[]) {
    if (!Array.isArray(values) || values.some(value => !Number.isInteger(value) || value < 0 || value > 255)) {
        throw new Error('Invalid wallet encoding');
    }
    return Uint8Array.from(values);
}

export class Wallet {
    readonly address: Address;
    readonly #keys: Keys;

    private constructor(address: Address, keys: Keys) {
        this.address = address;
        this.#keys = keys;
    }

    static generate(): Wallet {
        for (;;) {
            const keys = falcon512padded.keygen();
            const address = addressFromFalconKey(keys.publicKey);
            if (address) return new Wallet(address, keys);
        }
    }

    static fromRecoverySeed(seed: Uint8Array): Wallet {
        if (seed.length !== 32) throw new Error('Expected a 32-byte recovery seed');
        for (let attempt = 0; ; attempt++) {
            const expanded = sha512.create().update(Buffer.from(RECOVERY_DOMAIN)).update(seed)
                .update(Buffer.from(String(attempt))).digest();
            try {
                const keys = falcon512padded.keygen(expanded.subarray(0, 48));
                const address = addressFromFalconKey(keys.publicKey);
                if (address) return new Wallet(address, keys);
                keys.secretKey.fill(0);
            } finally {
                expanded.fill(0);
            }
        }
    }

    static import(file: WalletFile): Wallet {
        if (file.format !== KEY_FORMAT) throw new Error('Unsupported wallet format');
        const publicKey = keyBytes(file.public_key);
        const secretKey = keyBytes(file.secret_key);
        const address = addressFromFalconKey(publicKey);
        if (!address) throw new Error('Falcon key derives an on-curve address');
        const challenge = Buffer.from('quantana:wallet-key-check:v1');
        const proof = falcon512padded.sign(challenge, secretKey);
        if (!falcon512padded.verify(proof, challenge, publicKey)) throw new Error('Wallet keys do not match');
        return new Wallet(address, { publicKey, secretKey });
    }

    export(): WalletFile {
        return {
            format: KEY_FORMAT,
            public_key: [...this.#keys.publicKey],
            secret_key: [...this.#keys.secretKey],
        };
    }

    publicKey(): Uint8Array {
        return this.#keys.publicKey.slice();
    }

    signDigest(digest: Uint8Array): Uint8Array {
        if (digest.length !== 32) throw new Error('Falcon transaction digest must be 32 bytes');
        return falcon512padded.sign(digest, this.#keys.secretKey);
    }

    deriveMessagingMaterial(genesis: string): Uint8Array {
        return hkdf(sha512, this.#keys.secretKey, Buffer.from(genesis), Buffer.from('quantana:wallet:messages:v1'), 96);
    }
}

export async function signTransaction(params: {
    payer: Address;
    instructions: readonly Instruction[];
    lifetime: Lifetime;
    wallets: readonly Wallet[];
    classicalSigners?: readonly ClassicalSigner[];
    computeUnitLimit?: number;
    loadedAccountsDataSizeLimit?: number;
}): Promise<Uint8Array> {
    const { payer, instructions, lifetime, wallets, classicalSigners = [] } = params;
    if (wallets.length < 1 || wallets.length > 2) throw new Error('Expected one or two Falcon signers');
    if (!instructions.length) throw new Error('Expected at least one application instruction');
    if (instructions.some(ix => ix.programAddress === AUTHORIZATION_PROGRAM)) {
        throw new Error('Reserved authorization program');
    }

    const marker = Buffer.alloc(MAGIC.length + RECORD_BYTES * wallets.length);
    MAGIC.copy(marker);
    const message = setTransactionMessageLifetimeUsingBlockhash(
        { ...lifetime, lastValidBlockHeight: BigInt(lifetime.lastValidBlockHeight) },
        setTransactionMessageFeePayer(payer, createTransactionMessage({ version: 1 })),
    );
    const withLimits = setTransactionMessageLoadedAccountsDataSizeLimit(
        params.loadedAccountsDataSizeLimit ?? 64 * 1024 * 1024,
        setTransactionMessageComputeUnitLimit(params.computeUnitLimit ?? 400_000, message),
    );
    const compiled = compileTransactionMessage(appendTransactionMessageInstructions(
        [...instructions, { programAddress: AUTHORIZATION_PROGRAM, data: marker }],
        withLimits,
    ));
    if (compiled.numInstructions > 64 || compiled.numStaticAccounts > 64 || compiled.header.numSignerAccounts > 12) {
        throw new Error('Transaction exceeds Agave v1 account, signer or instruction limits');
    }
    const signers = compiled.staticAccounts.slice(0, compiled.header.numSignerAccounts);
    const requiredIndex = (address: Address) => {
        const index = signers.indexOf(address);
        if (index < 0) throw new Error(`Unexpected signer ${address}`);
        return index;
    };
    const indexedWallets = wallets.map(wallet => ({ index: requiredIndex(wallet.address), wallet }))
        .sort((left, right) => left.index - right.index);
    const allIndices = [
        ...indexedWallets.map(({ index }) => index),
        ...classicalSigners.map(signer => requiredIndex(signer.address)),
    ];
    if (new Set(allIndices).size !== allIndices.length) throw new Error('Duplicate signer');
    if (allIndices.length !== signers.length) throw new Error('Missing required signer');

    for (const [position, { index, wallet }] of indexedWallets.entries()) {
        const start = MAGIC.length + RECORD_BYTES * position;
        marker[start] = index;
        marker.set(wallet.publicKey(), start + 1);
    }
    const messageBytes = Buffer.from(getCompiledTransactionMessageEncoder().encode(compiled));
    if (messageBytes.length + signers.length * 64 > MAX_WIRE_BYTES) throw new Error('Transaction exceeds 4096 bytes');
    const markerStart = messageBytes.length - marker.length;
    // Kit is responsible for v1 wire encoding. Check that the proof frame ends the message.
    if (!messageBytes.subarray(markerStart, markerStart + MAGIC.length).equals(MAGIC)) {
        throw new Error('Unexpected v1 proof position');
    }
    messageBytes.set(marker, markerStart);
    const digest = sha256.create().update(Buffer.from(SIGNING_DOMAIN)).update(messageBytes).digest();
    const signatures = new Array<Uint8Array>(signers.length);
    for (const [position, { index, wallet }] of indexedWallets.entries()) {
        const start = MAGIC.length + RECORD_BYTES * position;
        const proof = wallet.signDigest(digest);
        if (proof.length !== PROOF_BYTES) throw new Error('Invalid padded Falcon proof length');
        marker.set(proof, start + 1 + PUBLIC_KEY_BYTES);
        const record = marker.subarray(start, start + RECORD_BYTES);
        signatures[index] = sha512.create().update(Buffer.from(COMMITMENT_DOMAIN)).update(digest).update(record).digest();
    }
    messageBytes.set(marker, markerStart);
    for (const signer of classicalSigners) {
        const signature = await signer.sign(Uint8Array.from(messageBytes));
        if (signature.length !== 64) throw new Error('Invalid Ed25519 signature length');
        signatures[requiredIndex(signer.address)] = signature;
    }
    return Buffer.concat([messageBytes, ...signatures]);
}

export function readSingleFalconTransaction(wire: Uint8Array) {
    if (wire.length > MAX_WIRE_BYTES || wire[0] !== 0x81 || wire[1] !== 1) {
        throw new Error('Expected a single-signer Falcon v1 transaction');
    }
    const message = Buffer.from(wire.subarray(0, -64));
    const compiled = getCompiledTransactionMessageDecoder().decode(message);
    if (compiled.version !== 1 || compiled.header.numSignerAccounts !== 1 ||
        !Buffer.from(getCompiledTransactionMessageEncoder().encode(compiled)).equals(message)) {
        throw new Error('Invalid v1 message encoding');
    }
    const instructions = compiled.instructionHeaders.map(({ programAccountIndex }, index) => {
        const { instructionAccountIndices, instructionData } = compiled.instructionPayloads[index];
        return { programAddress: compiled.staticAccounts[programAccountIndex],
            accounts: instructionAccountIndices, data: instructionData };
    });
    const auth = instructions.pop();
    const record = auth && Buffer.from(auth.data);
    if (!auth || auth.programAddress !== AUTHORIZATION_PROGRAM ||
        auth.accounts.length || !record || record.length !== MAGIC.length + RECORD_BYTES ||
        !record.subarray(0, MAGIC.length).equals(MAGIC) || record[MAGIC.length] !== 0 ||
        !message.subarray(-record.length).equals(record)) {
        throw new Error('Invalid Falcon authorization record');
    }
    const sender = compiled.staticAccounts[0];
    const publicKey = record.subarray(MAGIC.length + 1, MAGIC.length + 1 + PUBLIC_KEY_BYTES);
    const proof = record.subarray(-PROOF_BYTES);
    message.fill(0, message.length - PROOF_BYTES);
    const digest = sha256.create().update(Buffer.from(SIGNING_DOMAIN)).update(message).digest();
    const commitment = sha512.create().update(Buffer.from(COMMITMENT_DOMAIN)).update(digest)
        .update(record.subarray(MAGIC.length)).digest();
    if (addressFromFalconKey(publicKey) !== sender || !Buffer.from(commitment).equals(wire.subarray(-64)) ||
        !falcon512padded.verify(proof, digest, publicKey)) throw new Error('Invalid Falcon transaction signature');

    return { sender, signature: transactionId(wire), instructions };
}

export class RpcError extends Error {
    constructor(readonly code: number, message: string, readonly data?: unknown) {
        super(message);
        this.name = 'RpcError';
    }
}

export class Rpc {
    constructor(readonly url = 'http://127.0.0.1:8899') {}

    async request<T>(method: string, params: unknown[] = []): Promise<T> {
        const response = await fetch(this.url, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
            signal: AbortSignal.timeout(15_000),
        });
        if (!response.ok) throw new Error(`RPC HTTP status ${response.status}`);
        const body = await response.json() as { result?: T; error?: { code: number; message: string; data?: unknown } };
        if (body.error) throw new RpcError(body.error.code, body.error.message, body.error.data);
        if (!('result' in body)) throw new Error('Invalid JSON-RPC response');
        return body.result as T;
    }

    async lifetime(): Promise<Lifetime> {
        const { value } = await this.request<{ value: Lifetime }>('getLatestBlockhash', [{ commitment: 'confirmed' }]);
        return value;
    }

    async simulate(wire: Uint8Array) {
        const { value } = await this.request<{ value: { err: unknown; logs: string[] | null; unitsConsumed: number | null } }>(
            'simulateTransaction', [Buffer.from(wire).toString('base64'), { encoding: 'base64', commitment: 'confirmed', sigVerify: true }],
        );
        return value;
    }

    send(wire: Uint8Array, skipPreflight = false): Promise<string> {
        return this.request('sendTransaction', [
            Buffer.from(wire).toString('base64'),
            { encoding: 'base64', preflightCommitment: 'confirmed', skipPreflight },
        ]);
    }

    async confirm(signature: string, commitment: 'confirmed' | 'finalized' = 'confirmed', timeoutMs = 40_000): Promise<void> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            const { value: [status] } = await this.request<{
                value: [{ err: unknown; confirmationStatus: string } | null];
            }>('getSignatureStatuses', [[signature]]);
            if (status?.err) throw new Error(`Transaction failed: ${JSON.stringify(status.err)}`);
            if (status && (status.confirmationStatus === commitment || status.confirmationStatus === 'finalized')) return;
            await new Promise(resolve => setTimeout(resolve, 200));
        }
        throw new Error(`Confirmation timed out for ${signature}`);
    }

    async airdrop(address: Address, atoms: number): Promise<string> {
        if (!Number.isSafeInteger(atoms) || atoms <= 0) throw new Error('Invalid airdrop amount');
        const signature = await this.request<string>('requestAirdrop', [address, atoms, { commitment: 'confirmed' }]);
        await this.confirm(signature);
        return signature;
    }
}

export function transactionId(wire: Uint8Array): string {
    if (wire[0] !== 129 || wire.length < 106 || wire[1] < 1 || wire[1] > 12) {
        throw new Error('Invalid v1 wire transaction');
    }
    const signatureStart = wire.length - wire[1] * 64;
    if (signatureStart < 42) throw new Error('Missing v1 signatures');
    return getBase58Decoder().decode(wire.subarray(signatureStart, signatureStart + 64));
}
