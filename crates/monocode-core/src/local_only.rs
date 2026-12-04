//! Fork switch for a from-source build that stays on this Mac.
//!
//! [`enabled`] is true in this fork. It turns off the native update feed,
//! GitHub-star checks, npm CLI version checks, Devin, Expo push, and
//! downloads of MonoCode Host from the author's GitHub releases.
//! Official local agent CLIs, git, Linear, Jira, GitLab, and MCP stay.
//! The phone server stays; only the Expo push hop is off.
//! Return false from [`enabled`] to restore the upstream behavior.

pub fn enabled() -> bool {
    true
}

pub fn blocked(feature: &str) -> String {
    format!("{feature} is off in this local-only build.")
}

#[cfg(test)]
mod tests {
    #[test]
    fn this_fork_stays_on_the_machine() {
        assert!(super::enabled());
    }
}
