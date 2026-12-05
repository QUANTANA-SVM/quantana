use agave_transaction_view::transaction_view::UnsanitizedTransactionView;
use quantana_auth::{MAGIC, PUBLIC_KEY_BYTES, proof_commitment, signing_digest};
use quantana_sdk::{Wallet, default_transaction_config, serialize_transaction, sign_transaction};
use solana_hash::Hash;
use solana_instruction::Instruction;
use solana_keypair::Keypair;
use solana_message::{VersionedMessage, legacy::Message};
use solana_pubkey::Pubkey;
use solana_signer::Signer;
use solana_system_interface::instruction::{create_account, transfer};
use solana_transaction::versioned::VersionedTransaction;

fn blockhash() -> Hash {
    Hash::new_from_array([17; 32])
}

fn recipient() -> Pubkey {
    Pubkey::new_from_array([23; 32])
}

fn verify(transaction: &VersionedTransaction) -> bool {
    let wire = serialize_transaction(transaction).unwrap();
    let view = UnsanitizedTransactionView::try_new_unsanitized(wire.as_slice()).unwrap();
    quantana_auth::verify(&view)
}

fn hash(transaction: &VersionedTransaction) -> Hash {
    let wire = serialize_transaction(transaction).unwrap();
    let view = UnsanitizedTransactionView::try_new_unsanitized(wire.as_slice()).unwrap();
    quantana_auth::message_hash(&view).unwrap()
}

fn transfer_from(wallet: &Wallet, amount: u64) -> VersionedTransaction {
    sign_transaction(
        wallet.address(),
        &[transfer(&wallet.address(), &recipient(), amount)],
        blockhash(),
        default_transaction_config(),
        &[wallet],
        &[],
    )
    .unwrap()
}

#[test]
fn wallet_roundtrip_and_replay_identity() {
    let wallet = Wallet::generate();
    assert!(!wallet.address().is_on_curve());
    let restored = Wallet::import(wallet.export()).unwrap();
    assert_eq!(restored.address(), wallet.address());
    let first = transfer_from(&wallet, 1);
    let second = transfer_from(&restored, 1);
    assert!(verify(&first));
    assert!(verify(&second));
    assert_ne!(first.signatures, second.signatures);
    assert_eq!(hash(&first), hash(&second));
    assert_ne!(hash(&first), hash(&transfer_from(&wallet, 2)));
}

#[test]
fn rejects_invalid_proof_even_with_a_matching_wire_commitment() {
    let wallet = Wallet::generate();
    let mut transaction = transfer_from(&wallet, 1);
    let VersionedMessage::V1(mut canonical) = transaction.message.clone() else {
        unreachable!()
    };
    let proof_offset = MAGIC.len() + 1 + PUBLIC_KEY_BYTES;
    canonical.instructions.last_mut().unwrap().data[proof_offset..].fill(0);
    let digest = signing_digest(&VersionedMessage::V1(canonical).serialize());

    let VersionedMessage::V1(message) = &mut transaction.message else {
        unreachable!()
    };
    let data = &mut message.instructions.last_mut().unwrap().data;
    data[proof_offset + 20] ^= 0x80;
    transaction.signatures[0] = proof_commitment(&data[MAGIC.len()..], &digest);
    assert!(!verify(&transaction));

    let mut transaction = transfer_from(&wallet, 1);
    transaction
        .message
        .set_recent_blockhash(Hash::new_from_array([7; 32]));
    assert!(!verify(&transaction));
}

#[test]
fn ed25519_cannot_replace_falcon_authorization() {
    let wallet = Wallet::generate();
    let classical = Keypair::new();
    let instructions = [transfer(&wallet.address(), &recipient(), 1)];
    let message = VersionedMessage::Legacy(Message::new_with_blockhash(
        &instructions,
        Some(&wallet.address()),
        &blockhash(),
    ));
    let signature = classical.sign_message(&message.serialize());
    assert!(signature.verify(classical.pubkey().as_ref(), &message.serialize()));
    assert!(!verify(&VersionedTransaction {
        signatures: vec![signature],
        message
    }));
    let mut transaction = transfer_from(&wallet, 1);
    transaction.signatures[0] = classical.sign_message(&transaction.message.serialize());
    assert!(!verify(&transaction));
}

#[test]
fn verifies_multiple_falcon_signers_and_explicit_classical_cosigners() {
    let payer = Wallet::generate();
    let second = Wallet::generate();
    let classical = Keypair::new();
    for (new_account, falcon, classical_signers) in [
        (
            second.address(),
            vec![&second, &payer],
            Vec::<&dyn Signer>::new(),
        ),
        (
            classical.pubkey(),
            vec![&payer],
            vec![&classical as &dyn Signer],
        ),
    ] {
        let instruction = create_account(&payer.address(), &new_account, 1, 0, &recipient());
        let transaction = sign_transaction(
            payer.address(),
            &[instruction],
            blockhash(),
            default_transaction_config(),
            &falcon,
            &classical_signers,
        )
        .unwrap();
        assert!(verify(&transaction));
        let mut missing_signer = transaction;
        missing_signer.signatures[1] = Default::default();
        assert!(!verify(&missing_signer));
    }
}

#[test]
fn rejects_a_message_that_exceeds_the_v1_wire_limit() {
    let payer = Wallet::generate();
    let instruction = Instruction {
        program_id: recipient(),
        accounts: vec![],
        data: vec![7; 3_900],
    };
    let result = sign_transaction(
        payer.address(),
        &[instruction],
        blockhash(),
        default_transaction_config(),
        &[&payer],
        &[],
    );
    assert!(result.is_err());
}
