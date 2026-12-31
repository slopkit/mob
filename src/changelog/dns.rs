//! Finding a source's address when its DNS answers for IPv4 only.
//!
//! The release binary is static, and musl's resolver asks for IPv4 and IPv6
//! at once and gives up when either answer is an error. The cluster's DNS
//! names GitLab's private address with an A record and answers SERVFAIL for
//! AAAA, so every lookup failed from 10 to 31 December 2026 while the rest of
//! the cluster (glibc, which takes the half that worked) saw nothing wrong.
//! [`Ipv4Fallback`] asks once more for IPv4 alone before giving up.

use std::{
    io,
    net::{SocketAddr, ToSocketAddrs as _},
};

use dns_lookup::{AddrFamily, AddrInfoHints, SockType, getaddrinfo};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};

/// The system's resolver, then the same for IPv4 only.
pub struct Ipv4Fallback;

impl Resolve for Ipv4Fallback {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_owned();
        Box::pin(async move {
            // getaddrinfo blocks.
            let found = tokio::task::spawn_blocking(move || {
                first_that_works(|| system(&host), || ipv4_only(&host))
            })
            .await??;
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// What `system` finds, or else what `ipv4` finds. When both fail, the
/// system's error: it is the one that says what is wrong.
fn first_that_works(
    system: impl FnOnce() -> io::Result<Vec<SocketAddr>>,
    ipv4: impl FnOnce() -> io::Result<Vec<SocketAddr>>,
) -> io::Result<Vec<SocketAddr>> {
    system().or_else(|error| match ipv4() {
        Ok(found) if !found.is_empty() => Ok(found),
        _ => Err(error),
    })
}

fn system(host: &str) -> io::Result<Vec<SocketAddr>> {
    Ok((host, 0).to_socket_addrs()?.collect())
}

fn ipv4_only(host: &str) -> io::Result<Vec<SocketAddr>> {
    let hints = AddrInfoHints {
        address: AddrFamily::Inet.into(),
        socktype: SockType::Stream.into(),
        ..AddrInfoHints::default()
    };
    getaddrinfo(Some(host), None, Some(hints))?
        .map(|found| found.map(|a| a.sockaddr))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn servfail() -> io::Result<Vec<SocketAddr>> {
        Err(io::Error::other("Temporary failure in name resolution"))
    }

    #[test]
    fn ipv4_alone_is_asked_only_after_a_failure() {
        let v6: Vec<SocketAddr> = vec!["[2001:db8::1]:0".parse().unwrap()];
        let v4: Vec<SocketAddr> = vec!["192.0.2.1:0".parse().unwrap()];
        let both = first_that_works(|| Ok(v6.clone()), || panic!("not needed"));
        assert_eq!(both.unwrap(), v6);
        let half = first_that_works(servfail, || Ok(v4.clone()));
        assert_eq!(half.unwrap(), v4);
    }

    #[test]
    fn a_name_that_does_not_resolve_keeps_the_first_error() {
        for second in [|| Err(io::Error::other("second")), || Ok(Vec::new())] {
            let error = first_that_works(servfail, second).unwrap_err();
            assert_eq!(error.to_string(), "Temporary failure in name resolution");
        }
    }

    #[test]
    fn ipv4_only_finds_ipv4() {
        let found = ipv4_only("localhost").unwrap();
        assert_eq!(found.first().map(SocketAddr::is_ipv4), Some(true));
        assert!(found.iter().all(SocketAddr::is_ipv4), "{found:?}");
    }
}
