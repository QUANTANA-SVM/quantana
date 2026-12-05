//! Generate Falcon wallets and compile ordinary Solana instructions into Quantana v1 transactions.
use anyhow::{Context, Result, ensure};
use pqcrypto_falcon::falconpadded512::{self, PublicKey, SecretKey};
use pqcrypto_traits::sign::{DetachedSignature, PublicKey as _, SecretKey as _};
use quantana_auth::{
    MAGIC, MAX_PROOFS, PROGRAM_ID, PROOF_BYTES, PUBLIC_KEY_BYTES, RECORD_BYTES, address,
    proof_commitment, signing_digest,
};
use serde::{Deserialize, Serialize};
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_message::{
    VersionedMessage,
    v1::{MAX_TRANSACTION_SIZE, Message, TransactionConfig},
};
use solana_pubkey::Pubkey;
use solana_signature::Signature;
use solana_signer::Signer;
use solana_transaction::versioned::VersionedTransaction;

const KEY_FORMAT: &str = "quantana-falcon-padded-512-v1";

pub struct Wallet {
    public_key: PublicKey,
    secret_key: SecretKey,
    address: Pubkey,
}

/// Unencrypted portable key data. Keep it private and use owner-only files.
#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct WalletFile {
    format: String,
    public_key: Vec<u8>,
    secret_key: Vec<u8>,
}

impl Wallet {
    pub fn generate() -> Self {
        loop {
            let (public_key, secret_key) = falconpadded512::keypair();
            if let Some(address) =
                address(public_key.as_bytes().try_into().expect("public key length"))
            {
                return Self {
                    public_key,
                    secret_key,
                    address,
                };
            }
        }
    }

    pub fn address(&self) -> Pubkey {
        self.address
    }

    pub fn export(&self) -> WalletFile {
        WalletFile {
            format: KEY_FORMAT.to_owned(),
            public_key: self.public_key.as_bytes().to_vec(),
            secret_key: self.secret_key.as_bytes().to_vec(),
        }
    }

    pub fn import(file: WalletFile) -> Result<Self> {
        ensure!(file.format == KEY_FORMAT, "unsupported wallet format");
        let public_key = PublicKey::from_bytes(&file.public_key).context("invalid public key")?;
        let secret_key = SecretKey::from_bytes(&file.secret_key).context("invalid secret key")?;
        let address = address(file.public_key.as_slice().try_into()?)
            .context("Falcon key derives an on-curve address")?;
        let challenge = b"quantana:wallet-key-check:v1";
        let proof = falconpadded512::detached_sign(challenge, &secret_key);
        falconpadded512::verify_detached_signature(&proof, challenge, &public_key)
            .context("wallet keys do not match")?;
        Ok(Self {
            public_key,
            secret_key,
            address,
        })
    }
}

/// Compile a transaction with at least one Falcon signer and optional classical
/// co-signers. All signers sign locally and must match the instruction metas.
pub fn sign_transaction(
    payer: Pubkey,
    instructions: &[Instruction],
    blockhash: Hash,
    config: TransactionConfig,
    wallets: &[&Wallet],
    classical: &[&dyn Signer],
) -> Result<VersionedTransaction> {
    ensure!(
        (1..=MAX_PROOFS).contains(&wallets.len()),
        "expected one or two Falcon signers"
    );
    ensure!(
        !instructions.is_empty(),
        "expected at least one application instruction"
    );
    ensure!(
        instructions.iter().all(|ix| ix.program_id != PROGRAM_ID),
        "reserved authorization program"
    );

    let mut instructions = instructions.to_vec();
    instructions.push(Instruction {
        program_id: PROGRAM_ID,
        accounts: vec![],
        data: vec![0; MAGIC.len() + RECORD_BYTES * wallets.len()],
    });
    let mut message = Message::try_compile_with_config(&payer, &instructions, blockhash, config)
        .context("compile Agave v1 message")?;
    let signer_count = usize::from(message.header.num_required_signatures);
    let signer_keys = &message.account_keys[..signer_count];
    let mut wallet_indices = wallets
        .iter()
        .map(|wallet| {
            let index = signer_keys
                .iter()
                .position(|key| *key == wallet.address())
                .context("Falcon wallet is not a required signer")?;
            Ok((index, *wallet))
        })
        .collect::<Result<Vec<_>>>()?;
    wallet_indices.sort_unstable_by_key(|(index, _)| *index);
    ensure!(
        wallet_indices.windows(2).all(|pair| pair[0].0 != pair[1].0),
        "duplicate Falcon wallet"
    );

    let data = &mut message
        .instructions
        .last_mut()
        .expect("authorization instruction")
        .data;
    data[..MAGIC.len()].copy_from_slice(MAGIC);
    for ((index, wallet), record) in wallet_indices
        .iter()
        .zip(data[MAGIC.len()..].chunks_exact_mut(RECORD_BYTES))
    {
        record[0] = u8::try_from(*index)?;
        record[1..1 + PUBLIC_KEY_BYTES].copy_from_slice(wallet.public_key.as_bytes());
    }
    let mut transaction = VersionedTransaction {
        message: VersionedMessage::V1(message),
        signatures: vec![Signature::default(); signer_count],
    };
    transaction
        .sanitize()
        .context("invalid Agave v1 transaction")?;
    ensure!(
        wincode::serialized_size(&transaction)? as usize <= MAX_TRANSACTION_SIZE,
        "Falcon transaction exceeds the Agave v1 limit of {MAX_TRANSACTION_SIZE} bytes"
    );
    let digest = signing_digest(&wincode::serialize(&transaction.message)?);
    let VersionedMessage::V1(message) = &mut transaction.message else {
        unreachable!()
    };
    let data = &mut message
        .instructions
        .last_mut()
        .expect("authorization instruction")
        .data;
    for ((index, wallet), record) in wallet_indices
        .iter()
        .zip(data[MAGIC.len()..].chunks_exact_mut(RECORD_BYTES))
    {
        let proof = falconpadded512::detached_sign(&digest, &wallet.secret_key);
        let proof_bytes = proof.as_bytes();
        ensure!(
            proof_bytes.len() == PROOF_BYTES,
            "invalid Falcon padded signature length"
        );
        record[1 + PUBLIC_KEY_BYTES..].copy_from_slice(proof_bytes);
        transaction.signatures[*index] = proof_commitment(record, &digest);
    }

    let full_message = wincode::serialize(&transaction.message)?;
    let signer_keys = &transaction.message.static_account_keys()[..signer_count];
    for signer in classical {
        let key = signer.try_pubkey()?;
        let index = signer_keys
            .iter()
            .position(|required| *required == key)
            .context("classical wallet is not a required signer")?;
        ensure!(
            transaction.signatures[index] == Signature::default(),
            "duplicate signer {key}"
        );
        transaction.signatures[index] = signer.try_sign_message(&full_message)?;
    }
    for (signature, key) in transaction.signatures.iter().zip(signer_keys) {
        ensure!(
            *signature != Signature::default(),
            "missing required signer {key}"
        );
    }
    Ok(transaction)
}

pub fn default_transaction_config() -> TransactionConfig {
    TransactionConfig::empty()
        .with_compute_unit_limit(400_000)
        .with_loaded_accounts_data_size_limit(64 * 1024 * 1024)
}

pub fn serialize_transaction(transaction: &VersionedTransaction) -> Result<Vec<u8>> {
    Ok(wincode::serialize(transaction)?)
}
