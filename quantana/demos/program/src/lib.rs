use anchor_lang::prelude::*;
use anchor_spl::token::{self, Burn, Mint, MintTo, Token, TokenAccount};

declare_id!("EVvJsyQrYhaE7v8pK8xzGfyAkGB93u76pDXaQ6x5yoCc");

#[program]
pub mod quantana_demo {
    use super::*;

    pub fn initialize_counter(ctx: Context<InitializeCounter>) -> Result<()> {
        ctx.accounts.counter.authority = ctx.accounts.authority.key();
        Ok(())
    }

    pub fn increment(ctx: Context<Increment>) -> Result<()> {
        let counter = &mut ctx.accounts.counter;
        counter.value = counter
            .value
            .checked_add(1)
            .ok_or(DemoError::CounterOverflow)?;
        Ok(())
    }

    pub fn initialize_bridge(ctx: Context<InitializeBridge>, source_chain: [u8; 32]) -> Result<()> {
        let bridge = &mut ctx.accounts.bridge;
        bridge.operator = ctx.accounts.operator.key();
        bridge.source_chain = source_chain;
        bridge.wrapped_mint = ctx.accounts.wrapped_mint.key();
        Ok(())
    }

    pub fn bridge_out(
        ctx: Context<BridgeOut>,
        nonce: u64,
        destination_chain: [u8; 32],
        recipient: Pubkey,
        amount: u64,
    ) -> Result<()> {
        require!(amount > 0, DemoError::ZeroAmount);
        token::burn(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                Burn {
                    mint: ctx.accounts.mint.to_account_info(),
                    from: ctx.accounts.holding.to_account_info(),
                    authority: ctx.accounts.sender.to_account_info(),
                },
            ),
            amount,
        )?;
        let outbound = &mut ctx.accounts.outbound;
        outbound.sender = ctx.accounts.sender.key();
        outbound.mint = ctx.accounts.mint.key();
        outbound.nonce = nonce;
        outbound.destination_chain = destination_chain;
        outbound.recipient = recipient;
        outbound.amount = amount;
        Ok(())
    }

    pub fn bridge_in(ctx: Context<BridgeIn>, burn_id: [u8; 32], amount: u64) -> Result<()> {
        require!(amount > 0, DemoError::ZeroAmount);
        let operator = ctx.accounts.operator.key();
        let bump = [ctx.bumps.bridge];
        let seeds: &[&[u8]] = &[b"bridge", operator.as_ref(), &bump];
        token::mint_to(
            CpiContext::new(
                ctx.accounts.token_program.key(),
                MintTo {
                    mint: ctx.accounts.wrapped_mint.to_account_info(),
                    to: ctx.accounts.destination.to_account_info(),
                    authority: ctx.accounts.bridge.to_account_info(),
                },
            )
            .with_signer(&[seeds]),
            amount,
        )?;
        let receipt = &mut ctx.accounts.receipt;
        receipt.burn_id = burn_id;
        receipt.destination = ctx.accounts.destination.key();
        receipt.amount = amount;
        Ok(())
    }
}

#[derive(Accounts)]
pub struct InitializeCounter<'info> {
    #[account(mut)]
    pub authority: Signer<'info>,
    #[account(init, payer = authority, space = 8 + Counter::INIT_SPACE, seeds = [b"counter", authority.key().as_ref()], bump)]
    pub counter: Account<'info, Counter>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
pub struct Increment<'info> {
    pub authority: Signer<'info>,
    #[account(mut, has_one = authority, seeds = [b"counter", authority.key().as_ref()], bump)]
    pub counter: Account<'info, Counter>,
}

#[derive(Accounts)]
pub struct InitializeBridge<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(init, payer = operator, space = 8 + Bridge::INIT_SPACE, seeds = [b"bridge", operator.key().as_ref()], bump)]
    pub bridge: Account<'info, Bridge>,
    #[account(init, payer = operator, mint::decimals = 6, mint::authority = bridge, seeds = [b"wrapped", bridge.key().as_ref()], bump)]
    pub wrapped_mint: Account<'info, Mint>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(nonce: u64)]
pub struct BridgeOut<'info> {
    #[account(mut)]
    pub sender: Signer<'info>,
    #[account(mut, token::mint = mint, token::authority = sender)]
    pub holding: Account<'info, TokenAccount>,
    #[account(mut)]
    pub mint: Account<'info, Mint>,
    #[account(init, payer = sender, space = 8 + Outbound::INIT_SPACE, seeds = [b"out", sender.key().as_ref(), &nonce.to_le_bytes()], bump)]
    pub outbound: Account<'info, Outbound>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[derive(Accounts)]
#[instruction(burn_id: [u8; 32])]
pub struct BridgeIn<'info> {
    #[account(mut)]
    pub operator: Signer<'info>,
    #[account(has_one = operator, has_one = wrapped_mint, seeds = [b"bridge", operator.key().as_ref()], bump)]
    pub bridge: Account<'info, Bridge>,
    #[account(mut, mint::authority = bridge)]
    pub wrapped_mint: Account<'info, Mint>,
    #[account(mut, token::mint = wrapped_mint)]
    pub destination: Account<'info, TokenAccount>,
    #[account(init, payer = operator, space = 8 + Receipt::INIT_SPACE, seeds = [b"in", bridge.key().as_ref(), &burn_id], bump)]
    pub receipt: Account<'info, Receipt>,
    pub token_program: Program<'info, Token>,
    pub system_program: Program<'info, System>,
}

#[account]
#[derive(InitSpace)]
pub struct Counter {
    pub authority: Pubkey,
    pub value: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Bridge {
    pub operator: Pubkey,
    pub source_chain: [u8; 32],
    pub wrapped_mint: Pubkey,
}

#[account]
#[derive(InitSpace)]
pub struct Outbound {
    pub sender: Pubkey,
    pub mint: Pubkey,
    pub nonce: u64,
    pub destination_chain: [u8; 32],
    pub recipient: Pubkey,
    pub amount: u64,
}

#[account]
#[derive(InitSpace)]
pub struct Receipt {
    pub burn_id: [u8; 32],
    pub destination: Pubkey,
    pub amount: u64,
}

#[error_code]
pub enum DemoError {
    #[msg("Counter overflow")]
    CounterOverflow,
    #[msg("Bridge amount must be positive")]
    ZeroAmount,
}
