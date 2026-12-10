"""httpx-backed transports for the effect drivers."""

from __future__ import annotations

import asyncio
import contextlib
import threading
from collections.abc import AsyncIterator, Iterator
from typing import Any

import httpx

from zipbox._effects import HttpRequest, HttpResponse
from zipbox._errors import ZipboxError

# A streamed exec can stay silent for hours; nothing here may impose a deadline.
_NO_TIMEOUT = httpx.Timeout(None, connect=30.0)


def _network_error(error: Exception) -> ZipboxError:
    # ConnectError covers DNS, refusal and the TLS handshake (a fresh box name refuses
    # TLS until its certificate lands); ConnectTimeout is the connect phase too. A
    # ReadError/WriteError may follow a request that was already sent.
    unsent = isinstance(error, (httpx.ConnectError, httpx.ConnectTimeout))
    return ZipboxError("unavailable", f"network error: {error}", retryable=True, unsent=unsent)


def _timeout(request: HttpRequest) -> dict[str, Any]:
    if request.timeout_s is None:
        return {}
    return {"timeout": httpx.Timeout(request.timeout_s)}


def _extensions(request: HttpRequest) -> dict[str, Any]:
    # A box dialled at its address (rule 14): httpcore sends this server name and checks
    # the certificate against it, not against the address in the URL.
    if request.server_name is None:
        return {}
    return {"extensions": {"sni_hostname": request.server_name}}


class _StreamState:
    def __init__(self, response: Any, chunks: Any) -> None:
        self.response = response
        self.chunks = chunks


class HttpxSyncTransport:
    """Blocking transport over ``httpx.Client``."""

    def __init__(self, client: httpx.Client | None = None) -> None:
        self._client = client or httpx.Client(timeout=_NO_TIMEOUT)

    def close(self) -> None:
        """Release the connection pool."""
        self._client.close()

    def send(self, request: HttpRequest) -> HttpResponse:
        """Perform an ``HttpRequest`` effect."""
        try:
            built = self._client.build_request(
                request.method,
                request.url,
                headers=request.headers,
                content=request.body,
                **_timeout(request),
                **_extensions(request),
            )
            response = self._client.send(built, stream=request.stream)
        except httpx.TransportError as error:
            raise _network_error(error) from error
        headers = {k.lower(): v for k, v in response.headers.items()}
        if request.stream:
            chunks: Iterator[bytes] = response.iter_bytes()
            return HttpResponse(
                response.status_code, headers, handle=_StreamState(response, chunks)
            )
        return HttpResponse(response.status_code, headers, response.content)

    def read_chunk(self, response: HttpResponse) -> bytes:
        """Perform a ``ReadChunk`` effect."""
        state: _StreamState = response.handle
        try:
            return bytes(next(state.chunks))
        except StopIteration:
            return b""
        except httpx.TransportError as error:
            raise _network_error(error) from error

    def read_all(self, response: HttpResponse) -> bytes:
        """Perform a ``ReadAll`` effect."""
        state: _StreamState = response.handle
        try:
            return b"".join(state.chunks)
        except httpx.TransportError as error:
            raise _network_error(error) from error
        finally:
            state.response.close()

    def close_stream(self, response: HttpResponse) -> None:
        """Perform a ``CloseStream`` effect."""
        state: _StreamState = response.handle
        state.response.close()

    def preconnect(self, request: HttpRequest) -> threading.Thread:
        """Perform a ``Preconnect`` effect: the request on a daemon thread, on this
        client's pool (``httpx.Client`` is thread-safe), its answer read and dropped."""
        thread = threading.Thread(target=self._preconnect, args=(request,), daemon=True)
        thread.start()
        return thread

    def _preconnect(self, request: HttpRequest) -> None:
        with contextlib.suppress(Exception):
            self._client.request(
                request.method, request.url, headers=request.headers, **_extensions(request)
            )

    def drop_preconnect(self, handle: Any) -> None:
        """Perform a ``DropPreconnect`` effect. A blocking request cannot be stopped
        from another thread; it is left to finish, and nothing reads it."""
        return None


class HttpxAsyncTransport:
    """Async transport over ``httpx.AsyncClient``."""

    def __init__(self, client: httpx.AsyncClient | None = None) -> None:
        self._client = client or httpx.AsyncClient(timeout=_NO_TIMEOUT)
        # Running pre-connects, held so the event loop does not collect them.
        self._preconnects: set[asyncio.Task[None]] = set()

    async def aclose(self) -> None:
        """Release the connection pool."""
        await self._client.aclose()

    async def send(self, request: HttpRequest) -> HttpResponse:
        """Perform an ``HttpRequest`` effect."""
        try:
            built = self._client.build_request(
                request.method,
                request.url,
                headers=request.headers,
                content=request.body,
                **_timeout(request),
                **_extensions(request),
            )
            response = await self._client.send(built, stream=request.stream)
        except httpx.TransportError as error:
            raise _network_error(error) from error
        headers = {k.lower(): v for k, v in response.headers.items()}
        if request.stream:
            chunks: AsyncIterator[bytes] = response.aiter_bytes()
            return HttpResponse(
                response.status_code, headers, handle=_StreamState(response, chunks)
            )
        return HttpResponse(response.status_code, headers, await response.aread())

    async def read_chunk(self, response: HttpResponse) -> bytes:
        """Perform a ``ReadChunk`` effect."""
        state: _StreamState = response.handle
        try:
            return bytes(await state.chunks.__anext__())
        except StopAsyncIteration:
            return b""
        except httpx.TransportError as error:
            raise _network_error(error) from error

    async def read_all(self, response: HttpResponse) -> bytes:
        """Perform a ``ReadAll`` effect."""
        state: _StreamState = response.handle
        parts: list[bytes] = []
        try:
            async for chunk in state.chunks:
                parts.append(bytes(chunk))
            return b"".join(parts)
        except httpx.TransportError as error:
            raise _network_error(error) from error
        finally:
            await state.response.aclose()

    async def close_stream(self, response: HttpResponse) -> None:
        """Perform a ``CloseStream`` effect."""
        state: _StreamState = response.handle
        await state.response.aclose()

    def preconnect(self, request: HttpRequest) -> asyncio.Task[None]:
        """Perform a ``Preconnect`` effect: the request as a task on this client's
        pool, its answer read and dropped. Never awaited by the operation."""
        task = asyncio.get_running_loop().create_task(self._preconnect(request))
        self._preconnects.add(task)
        task.add_done_callback(self._preconnects.discard)
        return task

    async def _preconnect(self, request: HttpRequest) -> None:
        with contextlib.suppress(Exception):
            await self._client.request(
                request.method, request.url, headers=request.headers, **_extensions(request)
            )

    def drop_preconnect(self, handle: Any) -> None:
        """Perform a ``DropPreconnect`` effect: cancel the task if it still runs."""
        if isinstance(handle, asyncio.Task):
            handle.cancel()
