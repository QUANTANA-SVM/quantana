use agave_transaction_view::transaction_view::UnsanitizedTransactionView;
use anyhow::{Context, Result, ensure};
use clap::{App, AppSettings, Arg, ArgMatches, SubCommand};
use quantana_sdk::{Wallet, default_transaction_config, serialize_transaction, sign_transaction};
use serde::Deserialize;
use solana_commitment_config::CommitmentConfig;
use solana_hash::Hash;
use solana_instruction::{AccountMeta, Instruction};
use solana_pubkey::Pubkey;
use solana_rpc_client::rpc_client::RpcClient;
use solana_rpc_client_api::config::RpcSimulateTransactionConfig;
use solana_system_interface::instruction::transfer;
use std::{
    fs::{File, OpenOptions},
    hint::black_box,
    os::unix::fs::OpenOptionsExt,
    thread::sleep,
    time::{Duration, Instant},
};

fn app() -> App<'static, 'static> {
    App::new("quantana")
        .version(env!("CARGO_PKG_VERSION"))
        .setting(AppSettings::SubcommandRequiredElseHelp)
        .arg(
            Arg::with_name("rpc")
                .long("rpc")
                .takes_value(true)
                .default_value("http://127.0.0.1:8899")
                .global(true),
        )
        .subcommand(
            SubCommand::with_name("new-wallet")
                .about("Generate a Falcon-512 keypair")
                .arg(Arg::with_name("file").required(true)),
        )
        .subcommand(
            SubCommand::with_name("address")
                .about("Show the wallet's network address")
                .arg(Arg::with_name("file").required(true)),
        )
        .subcommand(
            SubCommand::with_name("airdrop")
                .about("Request test QUANTANA from the local faucet")
                .arg(Arg::with_name("address").required(true))
                .arg(Arg::with_name("atoms").required(true)),
        )
        .subcommand(
            SubCommand::with_name("balance")
                .about("Show the balance in atoms")
                .arg(Arg::with_name("address").required(true)),
        )
        .subcommand(
            SubCommand::with_name("transfer")
                .about("Send QUANTANA using Falcon-512")
                .arg(Arg::with_name("file").required(true))
                .arg(Arg::with_name("recipient").required(true))
                .arg(Arg::with_name("atoms").required(true)),
        )
        .subcommand(
            SubCommand::with_name("send")
                .about("Sign and send a JSON array of Solana instructions")
                .arg(Arg::with_name("file").required(true))
                .arg(Arg::with_name("instructions").required(true))
                .arg(
                    Arg::with_name("cosigner")
                        .long("cosigner")
                        .takes_value(true),
                ),
        )
        .subcommand(
            SubCommand::with_name("bench")
                .about("Measure local Falcon authorization verification")
                .arg(Arg::with_name("count").default_value("10000")),
        )
}

fn load_wallet(path: &str) -> Result<Wallet> {
    Wallet::import(serde_json::from_reader(File::open(path)?)?)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct InstructionInput {
    program_id: String,
    accounts: Vec<AccountInput>,
    data: Vec<u8>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct AccountInput {
    address: String,
    signer: bool,
    writable: bool,
}

impl TryFrom<InstructionInput> for Instruction {
    type Error = anyhow::Error;

    fn try_from(input: InstructionInput) -> Result<Self> {
        let accounts = input
            .accounts
            .into_iter()
            .map(|account| {
                Ok(AccountMeta {
                    pubkey: account.address.parse()?,
                    is_signer: account.signer,
                    is_writable: account.writable,
                })
            })
            .collect::<Result<Vec<_>>>()?;
        Ok(Self {
            program_id: input.program_id.parse()?,
            accounts,
            data: input.data,
        })
    }
}

fn value<'a>(args: &'a ArgMatches<'_>, name: &str) -> &'a str {
    args.value_of(name).expect("required command argument")
}

fn main() -> Result<()> {
    let args = app().get_matches();
    let rpc = RpcClient::new_with_commitment(
        value(&args, "rpc").to_owned(),
        CommitmentConfig::confirmed(),
    );
    match args.subcommand() {
        ("new-wallet", Some(args)) => {
            let wallet = Wallet::generate();
            let file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .mode(0o600)
                .open(value(args, "file"))?;
            serde_json::to_writer(file, &wallet.export())?;
            println!("{}", wallet.address());
        }
        ("address", Some(args)) => println!("{}", load_wallet(value(args, "file"))?.address()),
        ("balance", Some(args)) => {
            println!("{}", rpc.get_balance(&value(args, "address").parse()?)?)
        }
        ("airdrop", Some(args)) => {
            let signature = rpc.request_airdrop(
                &value(args, "address").parse()?,
                value(args, "atoms").parse()?,
            )?;
            let deadline = Instant::now() + Duration::from_secs(30);
            while Instant::now() < deadline {
                if let Some(status) = rpc.get_signature_status_with_commitment(
                    &signature,
                    CommitmentConfig::confirmed(),
                )? {
                    status.context("faucet transaction failed")?;
                    println!("{signature}");
                    return Ok(());
                }
                sleep(Duration::from_millis(250));
            }
            anyhow::bail!("faucet confirmation timed out for {signature}");
        }
        ("transfer", Some(args)) => {
            let wallet = load_wallet(value(args, "file"))?;
            let instruction = transfer(
                &wallet.address(),
                &value(args, "recipient").parse()?,
                value(args, "atoms").parse()?,
            );
            send(&rpc, &wallet, &[instruction], None)?;
        }
        ("send", Some(args)) => {
            let payer = load_wallet(value(args, "file"))?;
            let cosigner = args.value_of("cosigner").map(load_wallet).transpose()?;
            let input: Vec<InstructionInput> =
                serde_json::from_reader(File::open(value(args, "instructions"))?)?;
            let instructions = input
                .into_iter()
                .map(Instruction::try_from)
                .collect::<Result<Vec<_>>>()?;
            send(&rpc, &payer, &instructions, cosigner.as_ref())?;
        }
        ("bench", Some(args)) => benchmark(value(args, "count").parse()?)?,
        _ => unreachable!("a subcommand is required"),
    }
    Ok(())
}

fn send(
    rpc: &RpcClient,
    payer: &Wallet,
    instructions: &[Instruction],
    cosigner: Option<&Wallet>,
) -> Result<()> {
    let mut wallets = vec![payer];
    wallets.extend(cosigner);
    let tx = sign_transaction(
        payer.address(),
        instructions,
        rpc.get_latest_blockhash()?,
        default_transaction_config(),
        &wallets,
        &[],
    )?;
    let simulation = rpc.simulate_transaction_with_config(
        &tx,
        RpcSimulateTransactionConfig {
            sig_verify: true,
            commitment: Some(CommitmentConfig::confirmed()),
            ..RpcSimulateTransactionConfig::default()
        },
    )?;
    ensure!(
        simulation.value.err.is_none(),
        "simulation failed: {:?}",
        simulation.value
    );
    println!("{}", rpc.send_and_confirm_transaction(&tx)?);
    Ok(())
}

fn benchmark(count: u32) -> Result<()> {
    ensure!(count > 0, "count must be positive");
    let wallet = Wallet::generate();
    let tx = sign_transaction(
        wallet.address(),
        &[transfer(
            &wallet.address(),
            &Pubkey::new_from_array([42; 32]),
            1,
        )],
        Hash::new_from_array([1; 32]),
        default_transaction_config(),
        &[&wallet],
        &[],
    )?;
    let wire = serialize_transaction(&tx)?;
    let view = UnsanitizedTransactionView::try_new_unsanitized(wire.as_slice())
        .map_err(|error| anyhow::anyhow!("decode transaction: {error:?}"))?;
    ensure!(
        quantana_auth::verify(&view),
        "benchmark transaction must verify"
    );
    let start = Instant::now();
    for _ in 0..count {
        ensure!(
            black_box(quantana_auth::verify(black_box(&view))),
            "verification failed"
        );
    }
    let elapsed = start.elapsed().as_secs_f64();
    let decisions_per_second = f64::from(count) / elapsed;
    println!(
        "wire_bytes={} checks={count} mean_us={:.2} checks_per_second={decisions_per_second:.0}",
        wire.len(),
        1_000_000.0 / decisions_per_second
    );
    Ok(())
}
