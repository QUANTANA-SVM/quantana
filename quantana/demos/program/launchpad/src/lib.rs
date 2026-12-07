use anchor_lang::{
    prelude::*,
    solana_program::{
        instruction::{get_stack_height, AccountMeta, Instruction, TRANSACTION_LEVEL_STACK_HEIGHT},
        program::{invoke, invoke_signed},
    },
    system_program::{self, Transfer},
};
use anchor_spl::{
    associated_token::AssociatedToken,
    token::{
        self, spl_token::instruction::AuthorityType, Burn, Mint, MintTo, SetAuthority, Token,
        TokenAccount, TransferChecked,
    },
    token_2022::{self, SyncNative, Token2022},
    token_interface,
};

declare_id!(Pubkey::from_str_const(env!("QTA_LAUNCHPAD_PROGRAM")));

const RAYDIUM: Pubkey = Pubkey::from_str_const(env!("QTA_RAYDIUM_PROGRAM"));
const TREASURY: Pubkey = Pubkey::from_str_const(env!("CPSWAP_LOCALNET_ADMIN"));
const RAYDIUM_FEE_ACCOUNT: Pubkey = Pubkey::from_str_const(env!("QTA_RAYDIUM_FEE_ACCOUNT"));
const NATIVE_MINT: Pubkey = pubkey!("9pan9bMn5HatX4EJdBwg9VgCa7Uz5HL8N1m5D3NdXejP");
const DECIMALS: u8 = 6;
const SELL_LIMIT: u64 = 1_000_000_000;
const VIRTUAL_BASE: u64 = 2 * SELL_LIMIT;
// The final marginal price equals the quote reserve divided by these 500 tokens.
const MIGRATION_BASE: u64 = SELL_LIMIT / 2;
const SUPPLY: u64 = SELL_LIMIT + MIGRATION_BASE;
const LEGACY_MIGRATION_QUOTE: u64 = 10_000_000_000;
const MIGRATION_QUOTE: u64 = 100_000_000_000_000;
const LEGACY_CURVE_SPACE: usize = 8 + Curve::INIT_SPACE;
const CURVE_SPACE: usize = LEGACY_CURVE_SPACE + size_of::<u64>();
const ACTION_FEE: u64 = 1_000_000_000;
#[cfg(feature = "fee-split")]
const BURN_FEE: u64 = ACTION_FEE / 2;
#[cfg(feature = "fee-split")]
const VALIDATOR_FEE: u64 = ACTION_FEE.div_ceil(2);
#[cfg(feature = "fee-split")]
const INCINERATOR: Pubkey = pubkey!("1nc1nerator11111111111111111111111111111111");
#[cfg(feature = "fee-split")]
const VALIDATOR_REWARDS: Pubkey = Pubkey::from_str_const(env!("QTA_VALIDATOR_REWARDS"));
const MIGRATION_RENT_BUDGET: u64 = 100_000_000;
const AMM_INITIALIZE: [u8; 8] = [175, 175, 109, 31, 13, 152, 155, 237];

#[program]
pub mod quantana_launchpad {
    use super::*;

    pub fn launch<'info>(ctx: Context<'info, Launch<'info>>, nonce: u64) -> Result<()> {
        let accounts = ctx.accounts;
        let user = accounts.user.to_account_info();
        let system = accounts.system_program.key();
        charge_fee(
            system,
            user.clone(),
            accounts.treasury.to_account_info(),
            ctx.remaining_accounts,
        )?;
        move_qta(
            system,
            user,
            accounts.vault.to_account_info(),
            Rent::get()?.minimum_balance(0),
            &[],
        )?;
        let curve = &mut accounts.curve;
        curve.creator = accounts.user.key();
        curve.mint = accounts.mint.key();
        curve.nonce = nonce;
        // Append immutable pricing terms while keeping the legacy Anchor account prefix readable.
        curve.to_account_info().try_borrow_mut_data()?[LEGACY_CURVE_SPACE..CURVE_SPACE]
            .copy_from_slice(&MIGRATION_QUOTE.to_le_bytes());
        let creator = curve.creator;
        let nonce_bytes = nonce.to_le_bytes();
        let bump = [ctx.bumps.curve];
        let seeds: &[&[u8]] = &[b"curve", creator.as_ref(), &nonce_bytes, &bump];
        let authority = curve.to_account_info();
        let mint = accounts.mint.to_account_info();
        let token = accounts.token_program.key();
        token::mint_to(
            CpiContext::new(
                token,
                MintTo {
                    mint: mint.clone(),
                    to: accounts.inventory.to_account_info(),
                    authority: authority.clone(),
                },
            )
            .with_signer(&[seeds]),
            SUPPLY,
        )?;
        token::set_authority(
            CpiContext::new(
                token,
                SetAuthority {
                    current_authority: authority,
                    account_or_mint: mint,
                },
            )
            .with_signer(&[seeds]),
            AuthorityType::MintTokens,
            None,
        )
    }

    pub fn buy<'info>(
        ctx: Context<'info, Trade<'info>>,
        amount: u64,
        max_quote: u64,
    ) -> Result<()> {
        let accounts = ctx.accounts;
        ensure_trading(&accounts.curve, amount)?;
        let sold = accounts
            .curve
            .sold
            .checked_add(amount)
            .ok_or(LaunchError::Arithmetic)?;
        require!(sold <= SELL_LIMIT, LaunchError::TradeSize);
        let target = migration_target(&accounts.curve)?;
        let cost = reserve(sold, target)? - reserve(accounts.curve.sold, target)?;
        require!(cost <= max_quote, LaunchError::Slippage);
        charge_fee(
            accounts.system_program.key(),
            accounts.user.to_account_info(),
            accounts.treasury.to_account_info(),
            ctx.remaining_accounts,
        )?;
        move_qta(
            accounts.system_program.key(),
            accounts.user.to_account_info(),
            accounts.vault.to_account_info(),
            cost,
            &[],
        )?;
        let curve = accounts.curve.key();
        let bump = [ctx.bumps.vault];
        let seeds: &[&[u8]] = &[b"vault", curve.as_ref(), &bump];
        token::transfer_checked(
            CpiContext::new(
                accounts.token_program.key(),
                TransferChecked {
                    from: accounts.inventory.to_account_info(),
                    mint: accounts.mint.to_account_info(),
                    to: accounts.holding.to_account_info(),
                    authority: accounts.vault.to_account_info(),
                },
            )
            .with_signer(&[seeds]),
            amount,
            DECIMALS,
        )?;
        accounts.curve.sold = sold;
        Ok(())
    }

    pub fn sell<'info>(
        ctx: Context<'info, Trade<'info>>,
        amount: u64,
        min_quote: u64,
    ) -> Result<()> {
        let accounts = ctx.accounts;
        ensure_trading(&accounts.curve, amount)?;
        let sold = accounts
            .curve
            .sold
            .checked_sub(amount)
            .ok_or(LaunchError::TradeSize)?;
        let target = migration_target(&accounts.curve)?;
        let payout = reserve(accounts.curve.sold, target)? - reserve(sold, target)?;
        require!(payout >= min_quote, LaunchError::Slippage);
        charge_fee(
            accounts.system_program.key(),
            accounts.user.to_account_info(),
            accounts.treasury.to_account_info(),
            ctx.remaining_accounts,
        )?;
        token::transfer_checked(
            CpiContext::new(
                accounts.token_program.key(),
                TransferChecked {
                    from: accounts.holding.to_account_info(),
                    mint: accounts.mint.to_account_info(),
                    to: accounts.inventory.to_account_info(),
                    authority: accounts.user.to_account_info(),
                },
            ),
            amount,
            DECIMALS,
        )?;
        let curve = accounts.curve.key();
        let bump = [ctx.bumps.vault];
        let seeds: &[&[u8]] = &[b"vault", curve.as_ref(), &bump];
        move_qta(
            accounts.system_program.key(),
            accounts.vault.to_account_info(),
            accounts.user.to_account_info(),
            payout,
            &[seeds],
        )?;
        accounts.curve.sold = sold;
        Ok(())
    }

    pub fn migrate<'info>(ctx: Context<'info, Migrate<'info>>) -> Result<()> {
        let accounts = ctx.accounts;
        require!(
            accounts.curve.sold == SELL_LIMIT && accounts.curve.pool == Pubkey::default(),
            LaunchError::NotGraduating
        );
        let quote = reserve(SELL_LIMIT, migration_target(&accounts.curve)?)?;
        let curve = accounts.curve.key();
        let mint = accounts.mint.key();
        let vault_bump = [ctx.bumps.vault];
        let pool_bump = [ctx.bumps.pool];
        let vault_seeds: &[&[u8]] = &[b"vault", curve.as_ref(), &vault_bump];
        let pool_seeds: &[&[u8]] = &[b"raydium-pool", mint.as_ref(), &pool_bump];
        let system = accounts.system_program.key();
        charge_fee(
            system,
            accounts.user.to_account_info(),
            accounts.treasury.to_account_info(),
            ctx.remaining_accounts,
        )?;
        move_qta(
            system,
            accounts.user.to_account_info(),
            accounts.vault.to_account_info(),
            MIGRATION_RENT_BUDGET,
            &[],
        )?;
        move_qta(
            system,
            accounts.vault.to_account_info(),
            accounts.wrapped_vault.to_account_info(),
            quote,
            &[vault_seeds],
        )?;
        token_2022::sync_native(CpiContext::new(
            accounts.quote_program.key(),
            SyncNative {
                account: accounts.wrapped_vault.to_account_info(),
            },
        ))?;
        seed_raydium(accounts, MIGRATION_BASE, quote, &[vault_seeds, pool_seeds])?;
        let lp_amount = {
            let data = accounts.lp.try_borrow_data()?;
            TokenAccount::try_deserialize(&mut &data[..])?.amount
        };
        token::burn(
            CpiContext::new(
                accounts.token_program.key(),
                Burn {
                    mint: accounts.lp_mint.to_account_info(),
                    from: accounts.lp.to_account_info(),
                    authority: accounts.vault.to_account_info(),
                },
            )
            .with_signer(&[vault_seeds]),
            lp_amount,
        )?;
        accounts.curve.pool = accounts.pool.key();
        let unused = accounts.vault.get_lamports();
        move_qta(
            system,
            accounts.vault.to_account_info(),
            accounts.user.to_account_info(),
            unused,
            &[vault_seeds],
        )
    }

    pub fn dex_swap<'info>(
        ctx: Context<'info, DexSwap<'info>>,
        amount: u64,
        minimum: u64,
    ) -> Result<()> {
        let accounts = ctx.accounts;
        let (raydium_accounts, destinations) = ctx
            .remaining_accounts
            .split_at_checked(12)
            .ok_or(LaunchError::InvalidFeeAccounts)?;
        require_keys_eq!(
            accounts.curve.pool,
            raydium_accounts[2].key(),
            LaunchError::InvalidPool
        );
        require!(
            accounts.curve.pool != Pubkey::default(),
            LaunchError::InvalidPool
        );
        charge_fee(
            accounts.system_program.key(),
            accounts.user.to_account_info(),
            accounts.treasury.to_account_info(),
            destinations,
        )?;

        let user = accounts.user.to_account_info();
        let mut keys = vec![AccountMeta::new_readonly(user.key(), true)];
        keys.extend(raydium_accounts.iter().map(|account| {
            if account.is_writable {
                AccountMeta::new(account.key(), false)
            } else {
                AccountMeta::new_readonly(account.key(), false)
            }
        }));
        let mut infos = vec![user];
        infos.extend_from_slice(raydium_accounts);
        infos.push(accounts.raydium.to_account_info());
        let mut data = vec![143, 190, 90, 218, 196, 30, 51, 222];
        data.extend_from_slice(&amount.to_le_bytes());
        data.extend_from_slice(&minimum.to_le_bytes());
        invoke(
            &Instruction {
                program_id: RAYDIUM,
                accounts: keys,
                data,
            },
            &infos,
        )?;
        Ok(())
    }
}

fn require_falcon(user: Pubkey) -> bool {
    // Top-level signer validation prevents CPI with an unrelated program's PDA signer.
    !user.is_on_curve() && get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT
}

fn move_qta<'info>(
    system: Pubkey,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    amount: u64,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    system_program::transfer(
        CpiContext::new(system, Transfer { from, to }).with_signer(seeds),
        amount,
    )
}

fn charge_fee<'info>(
    system: Pubkey,
    user: AccountInfo<'info>,
    treasury: AccountInfo<'info>,
    destinations: &[AccountInfo<'info>],
) -> Result<()> {
    #[cfg(not(feature = "fee-split"))]
    {
        let _ = destinations;
        move_qta(system, user, treasury, ACTION_FEE, &[])
    }
    #[cfg(feature = "fee-split")]
    {
        let _ = treasury;
        let [burn, validators] = destinations else {
            return err!(LaunchError::InvalidFeeAccounts);
        };
        require_keys_eq!(burn.key(), INCINERATOR, LaunchError::InvalidFeeAccounts);
        require_keys_eq!(
            validators.key(),
            VALIDATOR_REWARDS,
            LaunchError::InvalidFeeAccounts
        );
        require!(
            burn.key() != validators.key() && validators.key() != user.key(),
            LaunchError::InvalidFeeAccounts
        );
        move_qta(system, user.clone(), burn.clone(), BURN_FEE, &[])?;
        move_qta(system, user, validators.clone(), VALIDATOR_FEE, &[])
    }
}

fn ensure_trading(curve: &Curve, amount: u64) -> Result<()> {
    require!(
        curve.pool == Pubkey::default() && curve.sold < SELL_LIMIT,
        LaunchError::CurveClosed
    );
    require!(amount > 0, LaunchError::TradeSize);
    Ok(())
}

fn migration_target(curve: &Account<Curve>) -> Result<u64> {
    let account = curve.to_account_info();
    let data = account.try_borrow_data()?;
    match data.len() {
        LEGACY_CURVE_SPACE => Ok(LEGACY_MIGRATION_QUOTE),
        CURVE_SPACE => {
            let bytes = data[LEGACY_CURVE_SPACE..]
                .try_into()
                .map_err(|_| error!(LaunchError::InvalidCurveTerms))?;
            let target = u64::from_le_bytes(bytes);
            require!(target > 0, LaunchError::InvalidCurveTerms);
            Ok(target)
        }
        _ => err!(LaunchError::InvalidCurveTerms),
    }
}

fn reserve(sold: u64, target: u64) -> Result<u64> {
    // A single cumulative price makes buy/sell round trips symmetric in integer atoms.
    require!(sold <= SELL_LIMIT, LaunchError::TradeSize);
    let quote = u128::from(target) * u128::from(sold);
    let base = u128::from(
        VIRTUAL_BASE
            .checked_sub(sold)
            .ok_or(LaunchError::Arithmetic)?,
    );
    u64::try_from(quote.div_ceil(base)).map_err(|_| error!(LaunchError::Arithmetic))
}

fn seed_raydium<'info>(
    accounts: &Migrate<'info>,
    base: u64,
    quote: u64,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    let base_accounts = (
        accounts.mint.to_account_info(),
        accounts.inventory.to_account_info(),
        accounts.base_pool_vault.to_account_info(),
        accounts.token_program.to_account_info(),
    );
    let quote_accounts = (
        accounts.quote_mint.to_account_info(),
        accounts.wrapped_vault.to_account_info(),
        accounts.quote_pool_vault.to_account_info(),
        accounts.quote_program.to_account_info(),
    );
    let (a, b, amount0, amount1) = if base_accounts.0.key < quote_accounts.0.key {
        (base_accounts, quote_accounts, base, quote)
    } else {
        (quote_accounts, base_accounts, quote, base)
    };
    let entries = [
        (accounts.vault.to_account_info(), true, true),
        (accounts.config.to_account_info(), false, false),
        (accounts.amm_authority.to_account_info(), false, false),
        (accounts.pool.to_account_info(), true, true),
        (a.0, false, false),
        (b.0, false, false),
        (accounts.lp_mint.to_account_info(), true, false),
        (a.1, true, false),
        (b.1, true, false),
        (accounts.lp.to_account_info(), true, false),
        (a.2, true, false),
        (b.2, true, false),
        (accounts.fee_account.to_account_info(), true, false),
        (accounts.observation.to_account_info(), true, false),
        (accounts.token_program.to_account_info(), false, false),
        (a.3, false, false),
        (b.3, false, false),
        (
            accounts.associated_token_program.to_account_info(),
            false,
            false,
        ),
        (accounts.system_program.to_account_info(), false, false),
        (accounts.rent.to_account_info(), false, false),
    ];
    let mut data = AMM_INITIALIZE.to_vec();
    for value in [amount0, amount1, 0] {
        data.extend_from_slice(&value.to_le_bytes());
    }
    let metas = entries
        .iter()
        .map(|(info, writable, signer)| AccountMeta {
            pubkey: *info.key,
            is_signer: *signer,
            is_writable: *writable,
        })
        .collect();
    let mut infos: Vec<_> = entries.into_iter().map(|(info, _, _)| info).collect();
    infos.push(accounts.raydium.to_account_info());
    invoke_signed(
        &Instruction {
            program_id: RAYDIUM,
            accounts: metas,
            data,
        },
        &infos,
        seeds,
    )?;
    Ok(())
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct Launch<'info> {
    #[account(mut, constraint = require_falcon(user.key()) @ LaunchError::FalconRequired)]
    pub user: Signer<'info>,
    #[account(mut, address = TREASURY)]
    pub treasury: SystemAccount<'info>,
    #[account(init, payer = user, space = CURVE_SPACE, seeds = [b"curve", user.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub curve: Box<Account<'info, Curve>>,
    #[account(init, payer = user, seeds = [b"mint", curve.key().as_ref()], bump, mint::decimals = DECIMALS, mint::authority = curve)]
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vault", curve.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(init, payer = user, seeds = [b"inventory", curve.key().as_ref()], bump, token::mint = mint, token::authority = vault)]
    pub inventory: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Trade<'info> {
    #[account(mut, constraint = require_falcon(user.key()) @ LaunchError::FalconRequired)]
    pub user: Signer<'info>,
    #[account(mut, address = TREASURY)]
    pub treasury: SystemAccount<'info>,
    #[account(mut, has_one = mint)]
    pub curve: Box<Account<'info, Curve>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vault", curve.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, seeds = [b"inventory", curve.key().as_ref()], bump, token::mint = mint, token::authority = vault)]
    pub inventory: Box<Account<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = user)]
    pub holding: Box<Account<'info, TokenAccount>>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Migrate<'info> {
    #[account(mut, constraint = require_falcon(user.key()) @ LaunchError::FalconRequired)]
    pub user: Signer<'info>,
    #[account(mut, address = TREASURY)]
    pub treasury: SystemAccount<'info>,
    #[account(mut, has_one = mint)]
    pub curve: Box<Account<'info, Curve>>,
    pub mint: Box<Account<'info, Mint>>,
    #[account(mut, seeds = [b"vault", curve.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, seeds = [b"inventory", curve.key().as_ref()], bump, token::mint = mint, token::authority = vault)]
    pub inventory: Box<Account<'info, TokenAccount>>,
    #[account(address = NATIVE_MINT, mint::token_program = quote_program)]
    pub quote_mint: Box<InterfaceAccount<'info, token_interface::Mint>>,
    #[account(mut, associated_token::mint = quote_mint, associated_token::authority = vault, associated_token::token_program = quote_program)]
    pub wrapped_vault: Box<InterfaceAccount<'info, token_interface::TokenAccount>>,
    /// CHECK: The fixed executable accepts CPI with the supplied pool accounts.
    #[account(address = RAYDIUM, executable)]
    pub raydium: UncheckedAccount<'info>,
    /// CHECK: Raydium deserializes and validates this fixed config PDA.
    #[account(owner = RAYDIUM, seeds = [b"amm_config", &[0, 0]], bump, seeds::program = RAYDIUM)]
    pub config: UncheckedAccount<'info>,
    /// CHECK: Raydium validates its own authority PDA.
    pub amm_authority: UncheckedAccount<'info>,
    /// CHECK: Only this program can sign for this Raydium pool.
    #[account(mut, seeds = [b"raydium-pool", mint.key().as_ref()], bump)]
    pub pool: UncheckedAccount<'info>,
    /// CHECK: Raydium initializes its LP mint at a PDA, checked again with the SPL burn.
    #[account(mut)]
    pub lp_mint: UncheckedAccount<'info>,
    /// CHECK: Raydium creates this LP ATA for the vault PDA. Decoded only after that CPI.
    #[account(mut, seeds = [vault.key().as_ref(), token_program.key().as_ref(), lp_mint.key().as_ref()], bump, seeds::program = associated_token_program.key())]
    pub lp: UncheckedAccount<'info>,
    /// CHECK: Raydium validates and creates its base vault PDA.
    #[account(mut)]
    pub base_pool_vault: UncheckedAccount<'info>,
    /// CHECK: Raydium validates and creates its quote vault PDA.
    #[account(mut)]
    pub quote_pool_vault: UncheckedAccount<'info>,
    /// CHECK: This fixed receiver is further validated as a token account by Raydium.
    #[account(mut, address = RAYDIUM_FEE_ACCOUNT)]
    pub fee_account: UncheckedAccount<'info>,
    /// CHECK: Raydium validates and creates its observation state PDA.
    #[account(mut)]
    pub observation: UncheckedAccount<'info>,
    pub token_program: Program<'info, Token>,
    pub quote_program: Program<'info, Token2022>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
    pub rent: Sysvar<'info, Rent>,
}

#[account]
#[derive(InitSpace)]
pub struct Curve {
    pub creator: Pubkey,
    pub mint: Pubkey,
    pub nonce: u64,
    pub sold: u64,
    pub pool: Pubkey,
}

#[derive(Accounts)]
pub struct DexSwap<'info> {
    #[account(mut, constraint = require_falcon(user.key()) @ LaunchError::FalconRequired)]
    pub user: Signer<'info>,
    #[account(mut, address = TREASURY)]
    pub treasury: SystemAccount<'info>,
    pub curve: Box<Account<'info, Curve>>,
    /// CHECK: The fixed Raydium program validates the pool and all token accounts in the CPI.
    #[account(address = RAYDIUM, executable)]
    pub raydium: UncheckedAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[error_code]
pub enum LaunchError {
    #[msg("A top-level Quantana Falcon signer is required")]
    FalconRequired,
    #[msg("Invalid trade size")]
    TradeSize,
    #[msg("Quote limit exceeded")]
    Slippage,
    #[msg("The bonding curve is no longer trading")]
    CurveClosed,
    #[msg("The curve is not ready for migration")]
    NotGraduating,
    #[msg("Arithmetic overflow")]
    Arithmetic,
    #[msg("Invalid bonding curve pricing terms")]
    InvalidCurveTerms,
    #[msg("Invalid native fee recipients or missing swap accounts")]
    InvalidFeeAccounts,
    #[msg("The supplied pool is not the graduated pool for this curve")]
    InvalidPool,
}
