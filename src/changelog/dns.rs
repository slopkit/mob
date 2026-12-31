//! Finding a source's address when its DNS answers for IPv4 only.
//!
//! The release binary is static, and musl's resolver asks for IPv4 and IPv6
//! at once and gives up when either answer is an error. The cluster's DNS
//! names GitLab's private address with an A record and answers SERVFAIL for
//! AAAA, so every lookup failed from 10 to 31 December 2026 while the rest of
//! the cluster (glibc, which takes the half that worked) saw nothing wrong.
//! musl also waits 5 s for the answer that never comes before it gives up, so
//! [`Ipv4First`] asks for IPv4 alone and leaves the rest for names without it.

use std::{
    io,
    net::{SocketAddr, ToSocketAddrs as _},
};

use dns_lookup::{AddrFamily, AddrInfoHints, SockType, getaddrinfo};
use reqwest::dns::{Addrs, Name, Resolve, Resolving};

/// The IPv4 addresses of a name, or whatever the system finds when it has none.
pub struct Ipv4First;

/// How many lookups went through [`Ipv4First`].
#[cfg(test)]
pub static LOOKUPS: std::sync::atomic::AtomicUsize = std::sync::atomic::AtomicUsize::new(0);

impl Resolve for Ipv4First {
    fn resolve(&self, name: Name) -> Resolving {
        #[cfg(test)]
        LOOKUPS.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        let host = name.as_str().to_owned();
        Box::pin(async move {
            // getaddrinfo blocks.
            let found =
                tokio::task::spawn_blocking(move || ipv4_or(|| ipv4_only(&host), || system(&host)))
                    .await??;
            Ok(Box::new(found.into_iter()) as Addrs)
        })
    }
}

/// What `ipv4` finds, or else what `system` finds, or its error.
fn ipv4_or(
    ipv4: impl FnOnce() -> io::Result<Vec<SocketAddr>>,
    system: impl FnOnce() -> io::Result<Vec<SocketAddr>>,
) -> io::Result<Vec<SocketAddr>> {
    match ipv4() {
        Ok(found) if !found.is_empty() => Ok(found),
        _ => system(),
    }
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

    fn failure() -> io::Result<Vec<SocketAddr>> {
        Err(io::Error::other("Temporary failure in name resolution"))
    }

    #[test]
    fn a_name_with_ipv4_never_waits_for_the_rest() {
        let v4: Vec<SocketAddr> = vec!["192.0.2.1:0".parse().unwrap()];
        let found = ipv4_or(|| Ok(v4.clone()), || panic!("asked for IPv6 too"));
        assert_eq!(found.unwrap(), v4);
    }

    #[test]
    fn a_name_without_ipv4_is_left_to_the_system() {
        let v6: Vec<SocketAddr> = vec!["[2001:db8::1]:0".parse().unwrap()];
        for ipv4 in [failure, || Ok(Vec::new())] {
            assert_eq!(ipv4_or(ipv4, || Ok(v6.clone())).unwrap(), v6);
            let error = ipv4_or(ipv4, failure).unwrap_err();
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
