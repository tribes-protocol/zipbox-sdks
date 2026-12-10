"""Direct dial (sdks/conformance/README.md rule 14).

A detail that carries ``directIpv4`` is dialled at that address, with the TLS server name,
the certificate check and ``Host`` still the box's host. The handshake is tested against a
throwaway CA: the server name is the box's host, the chain is verified against it, and a
certificate for another name fails, for HTTP and the PTY.
"""

from __future__ import annotations

import asyncio
import datetime
import http.server
import json
import ssl
import threading
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import httpx
import pytest
from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import NameOID
from websockets.sync.server import ServerConnection, serve

from zipbox import AsyncZipbox, Zipbox, ZipboxError
from zipbox._core import ClientConfig, Core, dials_direct, direct_request
from zipbox._effects import HttpRequest
from zipbox._pty import WsConnect, WsRefused, _async_ws_connect, _sync_ws_connect
from zipbox._transport import HttpxSyncTransport

API = "https://api.test"
BOX_HOST = "box--direct.test"
KEY = "zb_" + "T" * 43
# A ready public box as a direct caller reads it: its origin, and the address to dial.
DETAIL = {
    "id": "sbx_1",
    "status": "running",
    "ready": True,
    "readiness": "ready",
    "baseUrl": "https://box--a.zbox.sh",
    "boxToken": "bt_direct",
    "directIpv4": "203.0.113.7",
}
EVENTS = (
    'event: start\ndata: {"id":"cmd_1"}\n\n'
    'event: exit\ndata: {"state":"exited","exitCode":0,"signal":null,"timedOut":false}\n\n'
)


class ControlPlane:
    """A control plane on 127.0.0.1 that answers every request with ``body`` and records
    each request's ``Zipbox-Connect``. The SDK's own client reaches it, as it must to
    dial directly: an ``http_client`` passed in turns direct dial off."""

    def __init__(self, body: Any) -> None:
        self.connect: list[str | None] = []
        plane = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_GET(self) -> None:
                plane.connect.append(self.headers.get("zipbox-connect"))
                payload = json.dumps(body).encode()
                self.send_response(200)
                self.send_header("content-type", "application/json")
                self.send_header("content-length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *_args: Any) -> None:
                return None

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.url = f"http://127.0.0.1:{self.server.server_address[1]}"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def control_plane(request: pytest.FixtureRequest) -> Iterator[ControlPlane]:
    """A control plane answering the parametrized body (default: an empty list)."""
    plane = ControlPlane(getattr(request, "param", []))
    try:
        yield plane
    finally:
        plane.close()


def test_header_sent_by_default(control_plane: ControlPlane) -> None:
    with Zipbox(KEY, base_url=control_plane.url) as client:
        client.sandboxes.list()
    assert control_plane.connect == ["direct"]


def test_header_not_sent_with_the_option_off(control_plane: ControlPlane) -> None:
    with Zipbox(KEY, base_url=control_plane.url, direct_connect=False) as client:
        client.sandboxes.list()
    assert control_plane.connect == [None]


def mock_client(seen: list[httpx.Request], detail: Any) -> httpx.Client:
    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=detail)

    return httpx.Client(transport=httpx.MockTransport(handler))


def test_an_injected_client_is_not_dialled_directly() -> None:
    # A client passed in may be proxied or mounted in ways the SDK cannot see, and a
    # proxy cannot complete a handshake for an address: no header, and an address a
    # control plane sent anyway is not used.
    seen: list[httpx.Request] = []
    client = Zipbox(KEY, base_url=API, http_client=mock_client(seen, DETAIL))
    client.sandbox("sbx_1").refresh()
    assert [request.headers.get("zipbox-connect") for request in seen] == [None]
    assert client._core._targets["sbx_1"].address is None


async def test_an_injected_async_client_is_not_dialled_directly() -> None:
    seen: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return httpx.Response(200, json=DETAIL)

    http_client = httpx.AsyncClient(transport=httpx.MockTransport(handler))
    async with AsyncZipbox(KEY, base_url=API, http_client=http_client) as client:
        await client.sandbox("sbx_1").refresh()
        assert client._core._targets["sbx_1"].address is None
    assert [request.headers.get("zipbox-connect") for request in seen] == [None]


@pytest.mark.parametrize("name", ["HTTPS_PROXY", "https_proxy", "ALL_PROXY", "all_proxy"])
def test_a_proxy_variable_turns_direct_dial_off(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    monkeypatch.setenv(name, "http://proxy.invalid:3128")
    assert not Core(ClientConfig(api_key=KEY, base_url=API)).direct


def test_a_system_proxy_turns_direct_dial_off(
    monkeypatch: pytest.MonkeyPatch, control_plane: ControlPlane
) -> None:
    # macOS and Windows proxy settings: no variable is set, and httpx and websockets
    # still go through the proxy, because they read getproxies() too.
    monkeypatch.setattr("zipbox._core.getproxies", lambda: {"https": "http://proxy.invalid:3128"})
    with Zipbox(KEY, base_url=control_plane.url) as client:
        client.sandboxes.list()
    assert control_plane.connect == [None]


def test_dials_direct_reads_the_https_and_all_proxies() -> None:
    assert dials_direct(True, {})
    assert dials_direct(True, {"http": "http://proxy.invalid:3128", "no": "localhost"})
    assert not dials_direct(True, {"https": "http://proxy.invalid:3128"})
    assert not dials_direct(True, {"all": "socks5://proxy.invalid:1080"})
    assert not dials_direct(False, {})


def test_direct_request_keeps_the_host() -> None:
    assert direct_request("https://box--a.zbox.sh/exec?x=1", "203.0.113.7") == (
        "https://203.0.113.7/exec?x=1",
        {"host": "box--a.zbox.sh"},
        "box--a.zbox.sh",
    )
    assert direct_request("http://box--a.test:8080/exec", "127.0.0.1") == (
        "http://127.0.0.1:8080/exec",
        {"host": "box--a.test:8080"},
        None,
    )
    assert direct_request("https://box--a.zbox.sh/exec", None) == (
        "https://box--a.zbox.sh/exec",
        {},
        None,
    )


class Issued:
    """A throwaway CA, and certificates it signs."""

    def __init__(self, tmp: Path) -> None:
        self.tmp = tmp
        self.key = ec.generate_private_key(ec.SECP256R1())
        name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "zipbox direct-dial test CA")])
        self.name = name
        now = datetime.datetime.now(datetime.timezone.utc)
        self.cert = (
            x509.CertificateBuilder()
            .subject_name(name)
            .issuer_name(name)
            .public_key(self.key.public_key())
            .serial_number(1)
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.BasicConstraints(ca=True, path_length=None), critical=True)
            .sign(self.key, hashes.SHA256())
        )
        self.ca_path = tmp / "ca.pem"
        self.ca_path.write_bytes(self.cert.public_bytes(serialization.Encoding.PEM))

    def server_context(self, host: str, server_names: list[str | None]) -> ssl.SSLContext:
        """A server context with a certificate for ``host`` that records each SNI."""
        key = ec.generate_private_key(ec.SECP256R1())
        now = datetime.datetime.now(datetime.timezone.utc)
        leaf = (
            x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, host)]))
            .issuer_name(self.name)
            .public_key(key.public_key())
            .serial_number(2)
            .not_valid_before(now - datetime.timedelta(minutes=1))
            .not_valid_after(now + datetime.timedelta(hours=1))
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(host)]), critical=False)
            .sign(self.key, hashes.SHA256())
        )
        cert_path = self.tmp / f"{host}.pem"
        key_path = self.tmp / f"{host}.key"
        cert_path.write_bytes(leaf.public_bytes(serialization.Encoding.PEM))
        key_path.write_bytes(
            key.private_bytes(
                serialization.Encoding.PEM,
                serialization.PrivateFormat.PKCS8,
                serialization.NoEncryption(),
            )
        )
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
        context.load_cert_chain(cert_path, key_path)

        def record(_socket: Any, name: str | None, _context: Any) -> None:
            server_names.append(name)

        context.sni_callback = record
        return context

    def client_context(self) -> ssl.SSLContext:
        return ssl.create_default_context(cafile=str(self.ca_path))


@pytest.fixture
def issued(tmp_path: Path) -> Issued:
    return Issued(tmp_path)


class TlsBox:
    """A box host serving HTTPS on 127.0.0.1 with ``context``: /exec, and records Host."""

    def __init__(self, context: ssl.SSLContext) -> None:
        self.hosts: list[str | None] = []
        box = self

        class Handler(http.server.BaseHTTPRequestHandler):
            def do_POST(self) -> None:
                box.hosts.append(self.headers.get("host"))
                self.rfile.read(int(self.headers.get("content-length") or 0))
                body = EVENTS.encode()
                self.send_response(200)
                self.send_header("content-type", "text/event-stream")
                self.send_header("content-length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)

            def log_message(self, *_args: Any) -> None:
                return None

        self.server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.server.socket = context.wrap_socket(self.server.socket, server_side=True)
        self.port = self.server.server_address[1]
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


def test_exec_dials_the_address_and_verifies_the_box_host(
    issued: Issued, monkeypatch: pytest.MonkeyPatch
) -> None:
    # The SDK's own client verifies with httpx's default context, which reads SSL_CERT_FILE.
    monkeypatch.setenv("SSL_CERT_FILE", str(issued.ca_path))
    server_names: list[str | None] = []
    box = TlsBox(issued.server_context(BOX_HOST, server_names))
    detail = {**DETAIL, "baseUrl": f"https://{BOX_HOST}:{box.port}", "directIpv4": "127.0.0.1"}
    plane = ControlPlane(detail)
    try:
        with Zipbox(KEY, base_url=plane.url) as client:
            result = client.sandbox("sbx_1").exec("true")
    finally:
        plane.close()
        box.close()
    assert result.exit_code == 0
    assert plane.connect == ["direct"]
    assert server_names == [BOX_HOST]
    assert box.hosts == [f"{BOX_HOST}:{box.port}"]


def test_a_certificate_for_another_name_fails_the_handshake(issued: Issued) -> None:
    server_names: list[str | None] = []
    box = TlsBox(issued.server_context("other.test", server_names))
    transport = HttpxSyncTransport(httpx.Client(verify=issued.client_context()))
    url, headers, server_name = direct_request(
        f"https://{BOX_HOST}:{box.port}/healthz", "127.0.0.1"
    )
    try:
        with pytest.raises(ZipboxError) as raised:
            transport.send(HttpRequest("GET", url, headers, server_name=server_name))
    finally:
        box.close()
    assert raised.value.unsent
    assert isinstance(raised.value.__cause__, httpx.ConnectError)
    assert "certificate verify failed" in str(raised.value.__cause__)
    assert server_names == [BOX_HOST]
    assert box.hosts == []


@pytest.fixture
def pty_box(issued: Issued, request: pytest.FixtureRequest) -> Iterator[tuple[int, list[Any]]]:
    """A terminal socket over TLS with a certificate for the parametrized name; yields its
    port and what it saw: SNIs, then the Host of each upgrade."""
    seen: list[Any] = []
    context = issued.server_context(request.param, seen)

    def handler(connection: ServerConnection) -> None:
        seen.append(connection.request.headers.get("host") if connection.request else None)
        connection.send("hi")

    server = serve(handler, "127.0.0.1", 0, ssl=context, subprotocols=["tribes.session"])
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        yield server.socket.getsockname()[1], seen
    finally:
        server.shutdown()


def pty_connect(port: int) -> WsConnect:
    return WsConnect(f"wss://{BOX_HOST}:{port}/?session=s1", ("tribes.session", "bt"), "127.0.0.1")


@pytest.mark.parametrize("pty_box", [BOX_HOST], indirect=True)
def test_pty_dials_the_address_and_verifies_the_box_host(
    issued: Issued, pty_box: tuple[int, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    # websockets verifies with the default context, which reads SSL_CERT_FILE.
    monkeypatch.setenv("SSL_CERT_FILE", str(issued.ca_path))
    port, seen = pty_box
    connection = _sync_ws_connect(pty_connect(port))
    try:
        assert connection.recv() == "hi"
    finally:
        connection.close()

    async def run() -> Any:
        connection = await _async_ws_connect(pty_connect(port))
        try:
            return await connection.recv()
        finally:
            await connection.close()

    assert asyncio.run(run()) == "hi"
    host = f"{BOX_HOST}:{port}"
    assert seen == [BOX_HOST, host, BOX_HOST, host]


@pytest.mark.parametrize("pty_box", ["other.test"], indirect=True)
def test_pty_refuses_a_certificate_for_another_name(
    issued: Issued, pty_box: tuple[int, list[Any]], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv("SSL_CERT_FILE", str(issued.ca_path))
    port, seen = pty_box
    with pytest.raises(WsRefused) as raised:
        _sync_ws_connect(pty_connect(port))
    assert isinstance(raised.value.__cause__, ssl.SSLCertVerificationError)
    with pytest.raises(WsRefused) as raised_async:
        asyncio.run(_async_ws_connect(pty_connect(port)))
    assert isinstance(raised_async.value.__cause__, ssl.SSLCertVerificationError)
    assert seen == [BOX_HOST, BOX_HOST]


@pytest.mark.parametrize("control_plane", [DETAIL], indirect=True)
def test_pty_target_carries_the_address(control_plane: ControlPlane) -> None:
    with Zipbox(KEY, base_url=control_plane.url) as client:
        detail = client.sandbox("sbx_1").refresh()
        assert detail.direct_ipv4 == "203.0.113.7"
        assert client._core._targets["sbx_1"].address == "203.0.113.7"
    with Zipbox(KEY, base_url=control_plane.url, direct_connect=False) as off:
        off.sandbox("sbx_1").refresh()
        assert off._core._targets["sbx_1"].address is None
