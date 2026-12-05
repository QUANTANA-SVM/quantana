//! Quantana's Falcon-512 authorization extension to the Agave v1 wire format.
use agave_transaction_view::{
    transaction_data::TransactionData, transaction_version::TransactionVersion,
    transaction_view::TransactionView,
};
use pqcrypto_falcon::falconpadded512;
use pqcrypto_traits::sign::{DetachedSignature, PublicKey};
use sha2::{Digest, Sha256, Sha512};
use solana_hash::Hash;
use solana_message::VersionedMessage;
use solana_pubkey::Pubkey;
use solana_signature::Signature;

pub const PROGRAM_ID: Pubkey = Pubkey::new_from_array([
    31, 94, 249, 120, 233, 127, 106, 144, 168, 86, 235, 88, 17, 187, 1, 243, 157, 145, 241, 169,
    97, 227, 65, 91, 133, 149, 220, 244, 117, 244, 3, 88,
]);
pub const ADDRESS_DOMAIN: &[u8] = b"quantana:falcon512:address:v1";
pub const SIGNING_DOMAIN: &[u8] = b"quantana:falcon512:transaction:v1";
pub const COMMITMENT_DOMAIN: &[u8] = b"quantana:falcon512:proof:v1";
pub const MAGIC: &[u8; 4] = b"QF01";
pub const PUBLIC_KEY_BYTES: usize = falconpadded512::public_key_bytes();
pub const PROOF_BYTES: usize = falconpadded512::signature_bytes();
pub const RECORD_BYTES: usize = 1 + PUBLIC_KEY_BYTES + PROOF_BYTES;
pub const MAX_PROOFS: usize = 2;

pub fn address(public_key: &[u8; PUBLIC_KEY_BYTES]) -> Option<Pubkey> {
    let digest = Sha256::new()
        .chain_update(ADDRESS_DOMAIN)
        .chain_update(public_key)
        .finalize();
    let address = Pubkey::new_from_array(digest.into());
    // An address usable as an Ed25519 public key must never be a PQ address.
    (!address.is_on_curve()).then_some(address)
}

pub fn signing_digest(canonical_message: &[u8]) -> [u8; 32] {
    Sha256::new()
        .chain_update(SIGNING_DOMAIN)
        .chain_update(canonical_message)
        .finalize()
        .into()
}

pub fn proof_commitment(record: &[u8], digest: &[u8; 32]) -> Signature {
    let mut hasher = Sha512::new();
    hasher.update(COMMITMENT_DOMAIN);
    hasher.update(digest);
    hasher.update(record);
    let bytes: [u8; 64] = hasher.finalize().into();
    Signature::from(bytes)
}

// A marker is the final v1 instruction, with zero account indices. Its payload
// is the tail of the raw signed message in SIMD-0385's canonical wire layout.
enum Authorization<'a> {
    Classical,
    Falcon(&'a [u8]),
    Invalid,
}

fn records(data: &[u8]) -> Option<&[u8]> {
    let records = data.strip_prefix(MAGIC)?;
    let count = records.len() / RECORD_BYTES;
    if !(1..=MAX_PROOFS).contains(&count) || records.len() % RECORD_BYTES != 0 {
        return None;
    }
    Some(records)
}

pub fn valid_marker_data(data: &[u8]) -> bool {
    records(data).is_some()
}

fn authorization<const SANITIZED: bool, D: TransactionData>(
    transaction: &TransactionView<SANITIZED, D>,
) -> Authorization<'_> {
    if !matches!(transaction.version(), TransactionVersion::V1) {
        return Authorization::Classical;
    }

    let keys = transaction.static_account_keys();
    let mut instructions = transaction.instructions_iter().peekable();
    while let Some(ix) = instructions.next() {
        let Some(program_id) = keys.get(usize::from(ix.program_id_index)) else {
            return Authorization::Invalid;
        };
        if *program_id != PROGRAM_ID {
            continue;
        }
        if instructions.peek().is_some() || !ix.accounts.is_empty() {
            return Authorization::Invalid;
        }

        let Some(records) = records(ix.data) else {
            return Authorization::Invalid;
        };
        let mut previous = None;
        for record in records.chunks_exact(RECORD_BYTES) {
            let index = record[0];
            if index >= transaction.num_required_signatures()
                || previous.is_some_and(|earlier| earlier >= index)
            {
                return Authorization::Invalid;
            }
            previous = Some(index);
        }
        return Authorization::Falcon(records);
    }
    Authorization::Classical
}

fn canonical_message(message: &[u8], records: &[u8]) -> Vec<u8> {
    let mut bytes = message.to_vec();
    let start = bytes.len() - records.len();
    for record in bytes[start..].chunks_exact_mut(RECORD_BYTES) {
        record[1 + PUBLIC_KEY_BYTES..].fill(0);
    }
    bytes
}

/// The standard Agave transaction hash, with Falcon proof bytes normalized so
/// re-signing a witness cannot bypass the status cache for the same message.
pub fn message_hash<const SANITIZED: bool, D: TransactionData>(
    transaction: &TransactionView<SANITIZED, D>,
) -> Option<Hash> {
    let message = transaction.message_data();
    match authorization(transaction) {
        Authorization::Classical => Some(VersionedMessage::hash_raw_message(message)),
        Authorization::Falcon(records) => Some(VersionedMessage::hash_raw_message(
            &canonical_message(message, records),
        )),
        Authorization::Invalid => None,
    }
}

/// Shared entry point for TPU ingress, RPC, Bank verification and ledger replay.
pub fn verify<const SANITIZED: bool, D: TransactionData>(
    transaction: &TransactionView<SANITIZED, D>,
) -> bool {
    let signatures = transaction.signatures();
    let keys = transaction.static_account_keys();
    let message = transaction.message_data();
    let required = usize::from(transaction.num_required_signatures());
    if required == 0 || signatures.len() != required || keys.len() < required {
        return false;
    }

    match authorization(transaction) {
        Authorization::Classical => signatures
            .iter()
            .zip(keys)
            .all(|(signature, key)| signature.verify(key.as_ref(), message)),
        Authorization::Falcon(records) => {
            if transaction.data().len() > solana_message::v1::MAX_TRANSACTION_SIZE {
                return false;
            }
            let digest = signing_digest(&canonical_message(message, records));
            let mut records = records.chunks_exact(RECORD_BYTES).peekable();
            signatures
                .iter()
                .zip(keys)
                .enumerate()
                .all(|(index, (signature, key))| {
                    if records
                        .peek()
                        .is_some_and(|record| usize::from(record[0]) == index)
                    {
                        let record = records.next().expect("peeked record");
                        verify_falcon(key, signature, record, &digest)
                    } else {
                        signature.verify(key.as_ref(), message)
                    }
                })
        }
        Authorization::Invalid => false,
    }
}

fn verify_falcon(key: &Pubkey, signature: &Signature, record: &[u8], digest: &[u8; 32]) -> bool {
    let (public_key_bytes, proof_bytes) = record[1..].split_at(PUBLIC_KEY_BYTES);
    let public_key_bytes = public_key_bytes
        .try_into()
        .expect("fixed public key length");
    if address(public_key_bytes).as_ref() != Some(key)
        || proof_commitment(record, digest) != *signature
    {
        return false;
    }
    let Ok(public_key) = falconpadded512::PublicKey::from_bytes(public_key_bytes) else {
        return false;
    };
    let Ok(proof) = falconpadded512::DetachedSignature::from_bytes(proof_bytes) else {
        return false;
    };
    falconpadded512::verify_detached_signature(&proof, digest, &public_key).is_ok()
}
