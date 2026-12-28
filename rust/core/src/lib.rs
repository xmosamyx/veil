//! Veil's rules and storage. Nothing here depends on the web engine.
pub mod release;
pub mod address;
pub mod rules;
pub mod store;

/// A random identifier for sessions, folders and files.
pub fn random_id() -> String {
    let mut b = [0u8; 16];
    getrandom::fill(&mut b).expect("Windows random numbers are unavailable");
    b.iter().map(|x| format!("{x:02x}")).collect()
}
