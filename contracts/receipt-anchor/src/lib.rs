//! Receipt Anchor — binds a Stellar Pre-Flight verdict-receipt digest
//! (SHA-256 of the canonical receipt body) to a ledger timestamp.
//!
//! The contract stores ONLY the 32-byte digest, a verdict code, the
//! anchoring address, and the ledger sequence/timestamp of the first
//! anchor. No payment details ever touch the chain. First anchor wins:
//! a digest can never be re-dated or overwritten, so an anchored receipt
//! proves the check existed no later than the anchor ledger. It does not
//! prove the verdict was correct, and it is not a payment guarantee.
//!
//! Verdict codes: 0 = GO, 1 = RISKY, 2 = WILL_FAIL, 3 = ERROR.

#![no_std]

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short, Address, BytesN, Env,
};

#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct AnchorRecord {
    pub anchorer: Address,
    pub verdict: u32,
    pub ledger: u32,
    pub timestamp: u64,
}

#[contracttype]
enum DataKey {
    Anchor(BytesN<32>),
    Count,
}

// Keep records alive well beyond a hackathon judging window; anyone may
// re-extend by calling `anchor` again (idempotent) or via restore.
const TTL_THRESHOLD: u32 = 100_000;
const TTL_EXTEND_TO: u32 = 500_000;

#[contract]
pub struct ReceiptAnchor;

#[contractimpl]
impl ReceiptAnchor {
    /// Anchor `digest` with `verdict` code. Requires `anchorer` auth.
    /// Idempotent: if the digest is already anchored, returns the
    /// original record unchanged (first anchor wins).
    pub fn anchor(
        env: Env,
        anchorer: Address,
        digest: BytesN<32>,
        verdict: u32,
    ) -> AnchorRecord {
        anchorer.require_auth();
        let key = DataKey::Anchor(digest.clone());
        if let Some(existing) = env.storage().persistent().get::<_, AnchorRecord>(&key) {
            env.storage()
                .persistent()
                .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
            return existing;
        }
        let record = AnchorRecord {
            anchorer: anchorer.clone(),
            verdict,
            ledger: env.ledger().sequence(),
            timestamp: env.ledger().timestamp(),
        };
        env.storage().persistent().set(&key, &record);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::Count)
            .unwrap_or(0u64)
            + 1;
        env.storage().instance().set(&DataKey::Count, &count);
        env.events()
            .publish((symbol_short!("anchor"), digest), (anchorer, verdict));
        record
    }

    /// Look up an anchored digest. `None` means never anchored here —
    /// absence proves nothing about the receipt itself.
    pub fn get(env: Env, digest: BytesN<32>) -> Option<AnchorRecord> {
        env.storage()
            .persistent()
            .get(&DataKey::Anchor(digest))
    }

    /// Number of distinct digests anchored.
    pub fn count(env: Env) -> u64 {
        env.storage()
            .instance()
            .get(&DataKey::Count)
            .unwrap_or(0u64)
    }
}

#[cfg(test)]
mod test {
    use super::*;
    use soroban_sdk::{testutils::Address as _, Env};

    #[test]
    fn anchor_get_count_and_first_wins() {
        let env = Env::default();
        env.mock_all_auths();
        let id = env.register(ReceiptAnchor, ());
        let client = ReceiptAnchorClient::new(&env, &id);
        let a = Address::generate(&env);
        let b = Address::generate(&env);
        let digest = BytesN::from_array(&env, &[7u8; 32]);

        assert_eq!(client.get(&digest), None);
        assert_eq!(client.count(), 0);

        let rec = client.anchor(&a, &digest, &2u32);
        assert_eq!(rec.anchorer, a);
        assert_eq!(rec.verdict, 2);
        assert_eq!(client.get(&digest), Some(rec.clone()));
        assert_eq!(client.count(), 1);

        // Second anchor by someone else with a different verdict must
        // not overwrite or re-date the first record.
        let rec2 = client.anchor(&b, &digest, &0u32);
        assert_eq!(rec2, rec);
        assert_eq!(client.count(), 1);
    }
}
