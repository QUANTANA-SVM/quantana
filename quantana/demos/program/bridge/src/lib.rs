use anchor_lang::{
    prelude::*,
    solana_program::instruction::{get_stack_height, TRANSACTION_LEVEL_STACK_HEIGHT},
    system_program::{self, Transfer},
};
use anchor_spl::{
    associated_token::AssociatedToken,
    token_2022::spl_token_2022::extension::{
        BaseStateWithExtensions, ExtensionType, StateWithExtensions,
    },
    token_interface::{self, Mint, TokenAccount, TokenInterface, TransferChecked},
};

declare_id!(Pubkey::from_str_const(env!("QTA_BRIDGE_PROGRAM")));

const DECIMALS: u8 = 6;
const QTA_ATOMS_PER_SPL_ATOM: u64 = 1000;

#[program]
pub mod quantana_native_bridge {
    use super::*;

    pub fn initialize(ctx: Context<Initialize>, config: RouteConfig) -> Result<()> {
        require!(
            config.cap > 0
                && config.remote_route != Pubkey::default()
                && config.mint != Pubkey::default()
                && config.remote_genesis != [0; 32],
            BridgeError::BadConfig
        );
        if config.native {
            require!(
                falcon(ctx.accounts.operator.key()),
                BridgeError::FalconRequired
            );
            let funded = qta_atoms(config.cap)?
                .checked_add(Rent::get()?.minimum_balance(0))
                .ok_or(BridgeError::Arithmetic)?;
            move_qta(
                ctx.accounts.system_program.key(),
                ctx.accounts.operator.to_account_info(),
                ctx.accounts.vault.to_account_info(),
                funded,
                &[],
            )?;
        }
        ctx.accounts.route.operator = ctx.accounts.operator.key();
        ctx.accounts.route.config = config;
        Ok(())
    }

    pub fn lock_spl(
        ctx: Context<LockSpl>,
        nonce: u64,
        recipient: Pubkey,
        amount: u64,
    ) -> Result<()> {
        let remote_route = ctx.accounts.route.config.remote_route;
        let remote_vault =
            Pubkey::find_program_address(&[b"qta", remote_route.as_ref()], &crate::ID).0;
        require!(
            recipient != remote_vault && recipient != Pubkey::default() && !recipient.is_on_curve(),
            BridgeError::BadRecipient
        );
        check_mint(&ctx.accounts.mint)?;
        ctx.accounts.route.accrue(amount)?;
        move_tokens(
            ctx.accounts.token_program.key(),
            ctx.accounts.mint.to_account_info(),
            ctx.accounts.holding.to_account_info(),
            ctx.accounts.escrow.to_account_info(),
            ctx.accounts.user.to_account_info(),
            amount,
            &[],
        )?;
        ctx.accounts.outbound.set_inner(Outbound {
            route: ctx.accounts.route.key(),
            sender: ctx.accounts.user.key(),
            nonce,
            recipient,
            amount,
        });
        Ok(())
    }

    pub fn release_qta(ctx: Context<ReleaseQta>, source_id: [u8; 32], amount: u64) -> Result<()> {
        ctx.accounts.route.accrue(amount)?;
        let route = ctx.accounts.route.key();
        let bump = [ctx.bumps.vault];
        let seeds: &[&[u8]] = &[b"qta", route.as_ref(), &bump];
        move_qta(
            ctx.accounts.system_program.key(),
            ctx.accounts.vault.to_account_info(),
            ctx.accounts.recipient.to_account_info(),
            qta_atoms(amount)?,
            &[seeds],
        )?;
        ctx.accounts.receipt.set_inner(Receipt {
            source_id,
            recipient: ctx.accounts.recipient.key(),
            amount,
        });
        Ok(())
    }

    pub fn lock_qta(
        ctx: Context<LockQta>,
        nonce: u64,
        recipient: Pubkey,
        amount: u64,
    ) -> Result<()> {
        require!(
            recipient != Pubkey::default() && recipient != ctx.accounts.route.config.remote_route,
            BridgeError::BadRecipient
        );
        ctx.accounts.route.redeem(amount)?;
        move_qta(
            ctx.accounts.system_program.key(),
            ctx.accounts.user.to_account_info(),
            ctx.accounts.vault.to_account_info(),
            qta_atoms(amount)?,
            &[],
        )?;
        ctx.accounts.outbound.set_inner(Outbound {
            route: ctx.accounts.route.key(),
            sender: ctx.accounts.user.key(),
            nonce,
            recipient,
            amount,
        });
        Ok(())
    }

    pub fn release_spl(
        ctx: Context<ReleaseSpl>,
        source_id: [u8; 32],
        recipient: Pubkey,
        amount: u64,
    ) -> Result<()> {
        check_mint(&ctx.accounts.mint)?;
        let route = &mut ctx.accounts.route;
        route.redeem(amount)?;
        let operator = route.operator;
        let bump = [ctx.bumps.route];
        let seeds: &[&[u8]] = &[b"route", operator.as_ref(), &bump];
        move_tokens(
            ctx.accounts.token_program.key(),
            ctx.accounts.mint.to_account_info(),
            ctx.accounts.escrow.to_account_info(),
            ctx.accounts.holding.to_account_info(),
            route.to_account_info(),
            amount,
            &[seeds],
        )?;
        ctx.accounts.receipt.set_inner(Receipt {
            source_id,
            recipient,
            amount,
        });
        Ok(())
    }
}

fn falcon(user: Pubkey) -> bool {
    // Signers on the native leg must come from Quantana's top-level verifier.
    !user.is_on_curve() && get_stack_height() == TRANSACTION_LEVEL_STACK_HEIGHT
}

fn qta_atoms(amount: u64) -> Result<u64> {
    amount
        .checked_mul(QTA_ATOMS_PER_SPL_ATOM)
        .ok_or_else(|| error!(BridgeError::Arithmetic))
}

fn check_mint(mint: &InterfaceAccount<Mint>) -> Result<()> {
    require!(
        mint.decimals == DECIMALS
            && mint.freeze_authority.is_none()
            && mint.mint_authority.is_none(),
        BridgeError::UnsupportedMint
    );
    let info = mint.to_account_info();
    let data = info.try_borrow_data()?;
    let state =
        StateWithExtensions::<anchor_spl::token_2022::spl_token_2022::state::Mint>::unpack(&data)?;
    // Only metadata is allowed so a transfer cannot withhold funds or run a hook.
    require!(
        state
            .get_extension_types()?
            .iter()
            .all(|extension| matches!(
                extension,
                ExtensionType::MetadataPointer | ExtensionType::TokenMetadata
            )),
        BridgeError::UnsupportedMint
    );
    Ok(())
}

fn move_qta<'info>(
    system: Pubkey,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    amount: u64,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    require_keys_neq!(*from.key, *to.key, BridgeError::BadRecipient);
    system_program::transfer(
        CpiContext::new(system, Transfer { from, to }).with_signer(seeds),
        amount,
    )
}

fn move_tokens<'info>(
    program: Pubkey,
    mint: AccountInfo<'info>,
    from: AccountInfo<'info>,
    to: AccountInfo<'info>,
    authority: AccountInfo<'info>,
    amount: u64,
    seeds: &[&[&[u8]]],
) -> Result<()> {
    require_keys_neq!(*from.key, *to.key, BridgeError::BadRecipient);
    token_interface::transfer_checked(
        CpiContext::new(
            program,
            TransferChecked {
                mint,
                from,
                to,
                authority,
            },
        )
        .with_signer(seeds),
        amount,
        DECIMALS,
    )
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(init, payer = operator, space = 8 + Route::INIT_SPACE, seeds = [b"route", operator.key().as_ref()], bump)]
    pub route: Account<'info, Route>,
    #[account(mut, seeds = [b"qta", route.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct LockSpl<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(mut, constraint = !route.config.native @ BridgeError::WrongLeg)]
    pub route: Box<Account<'info, Route>>,
    #[account(address = route.config.mint, mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, token::mint = mint, token::authority = user, token::token_program = token_program)]
    pub holding: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = route, associated_token::token_program = token_program)]
    pub escrow: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(init, payer = user, space = 8 + Outbound::INIT_SPACE, seeds = [b"out", route.key().as_ref(), user.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub outbound: Account<'info, Outbound>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(source_id: [u8; 32])]
pub struct ReleaseQta<'info> {
    #[account(mut, constraint = falcon(operator.key()) @ BridgeError::FalconRequired)]
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator, constraint = route.config.native @ BridgeError::WrongLeg)]
    pub route: Account<'info, Route>,
    #[account(mut, seeds = [b"qta", route.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(mut, constraint = recipient.key() != Pubkey::default() && !recipient.key().is_on_curve() @ BridgeError::BadRecipient)]
    pub recipient: SystemAccount<'info>,
    #[account(init, payer = operator, space = 8 + Receipt::INIT_SPACE, seeds = [b"in", route.key().as_ref(), source_id.as_ref()], bump)]
    pub receipt: Account<'info, Receipt>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct LockQta<'info> {
    #[account(mut, constraint = falcon(user.key()) @ BridgeError::FalconRequired)]
    pub user: Signer<'info>,
    #[account(mut, constraint = route.config.native @ BridgeError::WrongLeg)]
    pub route: Account<'info, Route>,
    #[account(mut, seeds = [b"qta", route.key().as_ref()], bump)]
    pub vault: SystemAccount<'info>,
    #[account(init, payer = user, space = 8 + Outbound::INIT_SPACE, seeds = [b"out", route.key().as_ref(), user.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub outbound: Account<'info, Outbound>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(source_id: [u8; 32], recipient: Pubkey)]
pub struct ReleaseSpl<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(mut, has_one = operator, constraint = !route.config.native @ BridgeError::WrongLeg,
        seeds = [b"route", operator.key().as_ref()], bump)]
    pub route: Box<Account<'info, Route>>,
    #[account(address = route.config.mint, mint::token_program = token_program)]
    pub mint: Box<InterfaceAccount<'info, Mint>>,
    #[account(mut, associated_token::mint = mint, associated_token::authority = route, associated_token::token_program = token_program)]
    pub escrow: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(mut, token::mint = mint, token::authority = recipient, token::token_program = token_program)]
    pub holding: Box<InterfaceAccount<'info, TokenAccount>>,
    #[account(init, payer = operator, space = 8 + Receipt::INIT_SPACE, seeds = [b"in", route.key().as_ref(), source_id.as_ref()], bump)]
    pub receipt: Account<'info, Receipt>,
    pub token_program: Interface<'info, TokenInterface>,
    pub associated_token_program: Program<'info, AssociatedToken>,
    pub system_program: Program<'info, System>,
}

#[derive(AnchorSerialize, AnchorDeserialize, Clone, InitSpace)]
pub struct RouteConfig {
    pub native: bool,
    pub remote_genesis: [u8; 32],
    pub remote_route: Pubkey,
    pub mint: Pubkey,
    pub cap: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Route {
    pub operator: Pubkey,
    pub config: RouteConfig,
    /// SPL atoms currently locked on Solana or eligible for redemption on Quantana.
    pub outstanding: u64,
}

impl Route {
    fn accrue(&mut self, amount: u64) -> Result<()> {
        require!(amount > 0, BridgeError::ZeroAmount);
        let next = self
            .outstanding
            .checked_add(amount)
            .ok_or(BridgeError::Arithmetic)?;
        require!(next <= self.config.cap, BridgeError::CapExceeded);
        self.outstanding = next;
        Ok(())
    }

    fn redeem(&mut self, amount: u64) -> Result<()> {
        require!(amount > 0, BridgeError::ZeroAmount);
        self.outstanding = self
            .outstanding
            .checked_sub(amount)
            .ok_or(BridgeError::InsufficientBacking)?;
        Ok(())
    }
}

#[account]
#[derive(InitSpace)]
pub struct Outbound {
    pub route: Pubkey,
    pub sender: Pubkey,
    pub nonce: u64,
    pub recipient: Pubkey,
    pub amount: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub source_id: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
}

#[error_code]
pub enum BridgeError {
    #[msg("Invalid bridge configuration")]
    BadConfig,
    #[msg("Incorrect asset side of the bridge")]
    WrongLeg,
    #[msg("A top-level Quantana Falcon signer is required")]
    FalconRequired,
    #[msg("Unsupported mint configuration")]
    UnsupportedMint,
    #[msg("Invalid recipient")]
    BadRecipient,
    #[msg("Amount must be positive")]
    ZeroAmount,
    #[msg("Route cap exceeded")]
    CapExceeded,
    #[msg("Insufficient backing for redemption")]
    InsufficientBacking,
    #[msg("Arithmetic overflow")]
    Arithmetic,
}
