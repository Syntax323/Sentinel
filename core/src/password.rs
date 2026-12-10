//! Refuses passwords that guessing tools try first. Someone who copies the wallet file can guess
//! as often as they like, so the password is what stands between them and the money.
use crate::Result;
use unicode_normalization::UnicodeNormalization;

const MIN_LENGTH: usize = 10;
const MIN_SURPRISES: usize = 8;

const COMMON: &[&str] = &[
    "password", "passwort", "passw0rd", "p@ssword", "p@ssw0rd", "letmein", "welcome", "iloveyou", "admin", "master", "login",
    "secret", "dragon", "monkey", "football", "baseball", "superman", "batman", "pokemon", "minecraft", "princess", "sunshine",
    "shadow", "whatever", "trustno", "starwars", "computer", "internet", "ethereum", "bitcoin", "crypto", "wallet", "sentinel",
    "metamask", "blockchain", "changeme", "default", "summer", "winter", "spring", "autumn",
];
const ROWS: &[&str] = &["1234567890", "qwertyuiop", "asdfghjkl", "zxcvbnm", "abcdefghijklmnopqrstuvwxyz"];

/// Counts characters a guesser could not predict: common words count once, and
/// repeats ("aaa") and runs ("1234", "qwer", "cba") count only their first character.
fn surprises(password: &str) -> usize {
    let mut text = password.to_lowercase();
    for word in COMMON {
        text = text.replace(word, "\u{1}");
    }
    let chars: Vec<char> = text.chars().collect();
    let predictable = |a: char, b: char| {
        a == b || ROWS.iter().any(|r| r.find(a).zip(r.find(b)).is_some_and(|(x, y)| x.abs_diff(y) == 1))
    };
    let runs = chars.windows(2).filter(|w| predictable(w[0], w[1])).count();
    let mut distinct = chars.clone();
    distinct.sort();
    distinct.dedup();
    (chars.len() - runs.min(chars.len())).min(distinct.len() + 2)
}

pub fn check(password: &str) -> Result<()> {
    let password: zeroize::Zeroizing<String> = zeroize::Zeroizing::new(password.nfkc().collect());
    if password.chars().count() < MIN_LENGTH {
        return Err(format!("Use a password of at least {MIN_LENGTH} characters."));
    }
    if surprises(&password) < MIN_SURPRISES {
        return Err("That password is too easy to guess. Try four or more unrelated words.".into());
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::check;

    #[test]
    fn passwords() {
        for bad in ["short", "1234567890", "aaaaaaaaaaaa", "password123", "Password1234!", "qwertyuiop", "ethereum2026", "abcabcabcabc", "          "] {
            assert!(check(bad).is_err(), "{bad}");
        }
        for good in ["correct horse battery", "correct horse", "zebra-quartz-9917-lamp", "x7Kp2mWq9z", "pässword ﬁne 123 tree"] {
            assert!(check(good).is_ok(), "{good}");
        }
    }
}
