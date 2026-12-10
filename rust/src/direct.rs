//! Direct dial (sdks/conformance/README.md rule 14): a box whose detail names its host
//! address (`directIpv4`) is connected to at that address, with the TLS server name, the
//! certificate check and `Host` still its origin's host, so a fresh or moved box answers
//! before any resolver knows its name.

use std::collections::HashMap;
use std::net::{IpAddr, SocketAddr};
use std::sync::{Arc, Mutex};

use reqwest::dns::{Addrs, Name, Resolve, Resolving};
use tokio_tungstenite::tungstenite::handshake::client::{Request, Response};
use tokio_tungstenite::tungstenite::Error as WsError;
use tokio_tungstenite::{Connector, MaybeTlsStream, WebSocketStream};

/// What tells the control plane this client dials box addresses itself.
pub(crate) const DIRECT_CONNECT_HEADER: &str = "zipbox-connect";

/// The variables that route this client through a proxy, which would resolve the box's
/// name itself.
const PROXY_VARIABLES: [&str; 4] = ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"];

/// The address each box host was named at, shared by the client and its resolver.
pub(crate) type Addresses = Arc<Mutex<HashMap<String, IpAddr>>>;

/// Whether a proxy applies to this process.
pub(crate) fn proxied() -> bool {
    proxied_by(|name| std::env::var(name).ok())
}

fn proxied_by(var: impl Fn(&str) -> Option<String>) -> bool {
    PROXY_VARIABLES
        .iter()
        .any(|name| var(name).is_some_and(|value| !value.is_empty()))
}

/// Resolves a box host to the address its detail named, and every other name as the
/// system does. The port is the URL's: hyper sets it on an address that carries 0.
struct DirectResolver {
    addresses: Addresses,
}

impl Resolve for DirectResolver {
    fn resolve(&self, name: Name) -> Resolving {
        let host = name.as_str().to_string();
        let address = self
            .addresses
            .lock()
            .expect("direct addresses")
            .get(&host)
            .copied();
        Box::pin(async move {
            if let Some(address) = address {
                let addrs: Addrs = Box::new(std::iter::once(SocketAddr::new(address, 0)));
                return Ok(addrs);
            }
            let resolved: Vec<SocketAddr> =
                tokio::net::lookup_host((host.as_str(), 0)).await?.collect();
            let addrs: Addrs = Box::new(resolved.into_iter());
            Ok(addrs)
        })
    }
}

/// The builder of the client's own HTTP client: with the box-address resolver when it
/// dials directly.
pub(crate) fn http_builder(addresses: Option<Addresses>) -> reqwest::ClientBuilder {
    let builder = reqwest::Client::builder();
    match addresses {
        Some(addresses) => builder.dns_resolver(DirectResolver { addresses }),
        None => builder,
    }
}

/// A PTY socket at `address` when the box's detail named one (the TCP connection is
/// made here; tungstenite keeps the URL's host for the TLS server name and `Host`), else
/// by the URL's host.
pub(crate) async fn open_socket(
    request: Request,
    address: Option<IpAddr>,
    connector: Option<Connector>,
) -> std::result::Result<
    (
        WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>,
        Response,
    ),
    WsError,
> {
    let Some(address) = address else {
        return tokio_tungstenite::connect_async_tls_with_config(request, None, false, connector)
            .await;
    };
    let secure = request.uri().scheme_str() == Some("wss");
    let port = request
        .uri()
        .port_u16()
        .unwrap_or(if secure { 443 } else { 80 });
    let stream = tokio::net::TcpStream::connect(SocketAddr::new(address, port))
        .await
        .map_err(WsError::Io)?;
    tokio_tungstenite::client_async_tls_with_config(request, stream, None, connector).await
}

#[cfg(test)]
mod tests {
    use std::net::{IpAddr, Ipv4Addr};
    use std::sync::{Arc, Mutex};

    use futures::{SinkExt, StreamExt};
    use rcgen::{BasicConstraints, CertificateParams, DnType, IsCa, KeyPair};
    use rustls::pki_types::{CertificateDer, PrivatePkcs8KeyDer};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;
    use tokio_rustls::TlsAcceptor;
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    use tokio_tungstenite::tungstenite::Message;
    use tokio_tungstenite::Connector;

    use super::{http_builder, open_socket, proxied_by, Addresses};

    const BOX_HOST: &str = "box--direct.test";
    const LOOPBACK: IpAddr = IpAddr::V4(Ipv4Addr::LOCALHOST);

    #[test]
    fn any_proxy_variable_turns_direct_dial_off() {
        for name in ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"] {
            assert!(proxied_by(
                |var| (var == name).then(|| "http://proxy:3128".into())
            ));
        }
        assert!(!proxied_by(|_| None));
        assert!(!proxied_by(|_| Some(String::new())));
        assert!(!proxied_by(
            |var| (var == "HTTP_PROXY").then(|| "http://proxy:3128".into())
        ));
    }

    /// A throwaway CA (PEM and DER) and a certificate it signs for `name`, with its key.
    struct Issued {
        ca_pem: String,
        ca_der: CertificateDer<'static>,
        leaf: CertificateDer<'static>,
        key: PrivatePkcs8KeyDer<'static>,
    }

    fn issue(name: &str) -> Issued {
        let ca_key = KeyPair::generate().unwrap();
        let mut ca_params = CertificateParams::new(Vec::<String>::new()).unwrap();
        ca_params.is_ca = IsCa::Ca(BasicConstraints::Unconstrained);
        ca_params
            .distinguished_name
            .push(DnType::CommonName, "zipbox direct-dial test CA");
        let ca = ca_params.self_signed(&ca_key).unwrap();
        let leaf_key = KeyPair::generate().unwrap();
        let leaf = CertificateParams::new(vec![name.to_string()])
            .unwrap()
            .signed_by(&leaf_key, &ca, &ca_key)
            .unwrap();
        Issued {
            ca_pem: ca.pem(),
            ca_der: ca.der().clone(),
            leaf: leaf.der().clone(),
            key: PrivatePkcs8KeyDer::from(leaf_key.serialize_der()),
        }
    }

    /// What a TLS box saw: the server name of each handshake, the Host of each request.
    #[derive(Default)]
    struct Seen {
        server_names: Vec<String>,
        hosts: Vec<String>,
    }

    fn provider() -> Arc<rustls::crypto::CryptoProvider> {
        Arc::new(rustls::crypto::aws_lc_rs::default_provider())
    }

    /// A box host on 127.0.0.1 serving TLS with `issued`'s leaf. `websocket`: it accepts
    /// a terminal socket and sends "hi", else it answers one HTTP request with "ok".
    async fn tls_box(issued: &Issued, websocket: bool) -> (u16, Arc<Mutex<Seen>>) {
        let config = rustls::ServerConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_no_client_auth()
            .with_single_cert(vec![issued.leaf.clone()], issued.key.clone_key().into())
            .unwrap();
        let acceptor = TlsAcceptor::from(Arc::new(config));
        let listener = TcpListener::bind((LOOPBACK, 0)).await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Seen::default()));
        let record = seen.clone();
        tokio::spawn(async move {
            while let Ok((tcp, _)) = listener.accept().await {
                let acceptor = acceptor.clone();
                let record = record.clone();
                tokio::spawn(async move {
                    let start = acceptor.accept(tcp);
                    let mut tls = match start.await {
                        Ok(tls) => tls,
                        Err(_) => return,
                    };
                    let name = tls.get_ref().1.server_name().unwrap_or("").to_string();
                    record.lock().unwrap().server_names.push(name);
                    if websocket {
                        let hosts = record.clone();
                        let callback = move |request: &tokio_tungstenite::tungstenite::handshake::server::Request,
                                             mut response: tokio_tungstenite::tungstenite::handshake::server::Response| {
                            let host = request.headers().get("host").and_then(|h| h.to_str().ok()).unwrap_or("");
                            hosts.lock().unwrap().hosts.push(host.to_string());
                            response
                                .headers_mut()
                                .insert("sec-websocket-protocol", "tribes.session".parse().unwrap());
                            Ok(response)
                        };
                        if let Ok(mut ws) = tokio_tungstenite::accept_hdr_async(tls, callback).await
                        {
                            let _ = ws.send(Message::text("hi")).await;
                            let _ = ws.next().await;
                        }
                        return;
                    }
                    let mut head = Vec::new();
                    let mut buf = [0u8; 1024];
                    while !head.windows(4).any(|w| w == b"\r\n\r\n") {
                        match tls.read(&mut buf).await {
                            Ok(0) | Err(_) => return,
                            Ok(n) => head.extend_from_slice(&buf[..n]),
                        }
                    }
                    let text = String::from_utf8_lossy(&head).to_string();
                    let host = text
                        .lines()
                        .find_map(|line| {
                            line.strip_prefix("host: ")
                                .or_else(|| line.strip_prefix("Host: "))
                        })
                        .unwrap_or("")
                        .to_string();
                    record.lock().unwrap().hosts.push(host);
                    let _ = tls
                        .write_all(
                            b"HTTP/1.1 200 OK\r\ncontent-length: 2\r\nconnection: close\r\n\r\nok",
                        )
                        .await;
                    let _ = tls.shutdown().await;
                });
            }
        });
        (port, seen)
    }

    fn direct_http(issued: &Issued) -> reqwest::Client {
        let addresses = Addresses::default();
        addresses
            .lock()
            .unwrap()
            .insert(BOX_HOST.to_string(), LOOPBACK);
        http_builder(Some(addresses))
            .add_root_certificate(reqwest::Certificate::from_pem(issued.ca_pem.as_bytes()).unwrap())
            .build()
            .unwrap()
    }

    #[tokio::test]
    async fn http_dials_the_address_and_verifies_the_box_host() {
        let issued = issue(BOX_HOST);
        let (port, seen) = tls_box(&issued, false).await;
        let response = direct_http(&issued)
            .get(format!("https://{BOX_HOST}:{port}/healthz"))
            .send()
            .await
            .unwrap();
        assert_eq!(response.status(), 200);
        assert_eq!(response.text().await.unwrap(), "ok");
        let seen = seen.lock().unwrap();
        assert_eq!(seen.server_names, [BOX_HOST]);
        assert_eq!(seen.hosts, [format!("{BOX_HOST}:{port}")]);
    }

    #[tokio::test]
    async fn http_refuses_a_certificate_for_another_name() {
        let issued = issue("other.test");
        let (port, seen) = tls_box(&issued, false).await;
        let err = direct_http(&issued)
            .get(format!("https://{BOX_HOST}:{port}/healthz"))
            .send()
            .await
            .unwrap_err();
        // A handshake that failed is a connect error: unsent, as the client's ladder reads it.
        assert!(err.is_connect(), "{err:?}");
        assert!(format!("{err:?}").contains("NotValidForName"), "{err:?}");
        let seen = seen.lock().unwrap();
        assert_eq!(
            seen.server_names,
            Vec::<String>::new(),
            "no handshake completed"
        );
        assert!(seen.hosts.is_empty());
    }

    #[tokio::test]
    async fn http_verifies_the_chain() {
        let issued = issue(BOX_HOST);
        let (port, _) = tls_box(&issued, false).await;
        let addresses = Addresses::default();
        addresses
            .lock()
            .unwrap()
            .insert(BOX_HOST.to_string(), LOOPBACK);
        // The system roots: the throwaway CA is not one of them.
        let err = http_builder(Some(addresses))
            .build()
            .unwrap()
            .get(format!("https://{BOX_HOST}:{port}/healthz"))
            .send()
            .await
            .unwrap_err();
        assert!(err.is_connect(), "{err:?}");
        assert!(format!("{err:?}").contains("UnknownIssuer"), "{err:?}");
    }

    fn connector(issued: &Issued) -> Connector {
        let mut roots = rustls::RootCertStore::empty();
        roots.add(issued.ca_der.clone()).unwrap();
        let config = rustls::ClientConfig::builder_with_provider(provider())
            .with_safe_default_protocol_versions()
            .unwrap()
            .with_root_certificates(roots)
            .with_no_client_auth();
        Connector::Rustls(Arc::new(config))
    }

    fn terminal_request(port: u16) -> tokio_tungstenite::tungstenite::handshake::client::Request {
        let mut request = format!("wss://{BOX_HOST}:{port}/?session=s1")
            .into_client_request()
            .unwrap();
        request.headers_mut().insert(
            "sec-websocket-protocol",
            "tribes.session, bt".parse().unwrap(),
        );
        request
    }

    #[tokio::test]
    async fn pty_dials_the_address_and_verifies_the_box_host() {
        let issued = issue(BOX_HOST);
        let (port, seen) = tls_box(&issued, true).await;
        let (mut socket, _) = open_socket(
            terminal_request(port),
            Some(LOOPBACK),
            Some(connector(&issued)),
        )
        .await
        .unwrap();
        let message = socket.next().await.unwrap().unwrap();
        assert_eq!(message, Message::text("hi"));
        let _ = socket.close(None).await;
        let seen = seen.lock().unwrap();
        assert_eq!(seen.server_names, [BOX_HOST]);
        assert_eq!(seen.hosts, [format!("{BOX_HOST}:{port}")]);
    }

    #[tokio::test]
    async fn pty_refuses_a_certificate_for_another_name() {
        let issued = issue("other.test");
        let (port, seen) = tls_box(&issued, true).await;
        let refused = open_socket(
            terminal_request(port),
            Some(LOOPBACK),
            Some(connector(&issued)),
        )
        .await;
        let Err(err) = refused else {
            panic!("the socket opened on a certificate for another name");
        };
        assert!(format!("{err:?}").contains("NotValidForName"), "{err:?}");
        let seen = seen.lock().unwrap();
        assert!(seen.server_names.is_empty(), "no handshake completed");
        assert!(seen.hosts.is_empty());
    }
}
