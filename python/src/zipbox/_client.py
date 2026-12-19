"""The blocking client: ``Zipbox``. Each method drives one core operation."""

from __future__ import annotations

from collections.abc import Iterator, Mapping
from datetime import datetime
from pathlib import Path
from types import TracebackType
from typing import Any, TypeVar

import httpx

from zipbox._core import CommandLine, Core, exec_body, resolve_config
from zipbox._effects import Op, StreamOp, run_sync, stream_sync
from zipbox._models import (
    CommandInfo,
    ExecEvent,
    ExecResult,
    FileEntry,
    ForkSourcePolicy,
    Language,
    MachineSize,
    Preview,
    ResizeConfirmation,
    ResizePreview,
    ResizeResult,
    SandboxDeadline,
    SandboxDetail,
    SandboxFork,
    SandboxInfo,
    Signal,
    SshInfo,
    TailscaleStatus,
    Tier,
    TransitionCancelOutcome,
)
from zipbox._pty import Pty, new_state
from zipbox._transport import HttpxSyncTransport

T = TypeVar("T")


class Zipbox:
    """Blocking Zipbox client.

    >>> zb = Zipbox()  # reads ZIPBOX_API_KEY
    >>> box = zb.sandboxes.get_or_create("demo")
    >>> print(box.exec("uname -a").stdout)
    """

    def __init__(
        self,
        api_key: str | None = None,
        *,
        base_url: str | None = None,
        max_retries: int = 3,
        http_client: httpx.Client | None = None,
        retry_base_delay_s: float = 0.5,
        retry_max_delay_s: float = 30.0,
        poll_interval_s: float = 1.0,
        poll_max_interval_s: float = 10.0,
        pty_base_delay_s: float = 0.5,
        pty_max_delay_s: float = 30.0,
        direct_connect: bool = True,
    ) -> None:
        """Create a client. ``api_key`` defaults to ``$ZIPBOX_API_KEY`` and ``base_url``
        to ``$ZIPBOX_API_URL`` or https://api.tribes.xyz. No call has a default timeout.

        ``direct_connect`` (default True) connects to a box at the host address the API
        names (``direct_ipv4``) instead of resolving its name, with TLS server name,
        certificate check and Host still the box's host, so the API answers ready as
        soon as the host serves the box, without waiting for its public DNS record. It
        is off with an ``http_client`` you pass and behind a proxy (``HTTPS_PROXY`` or
        ``ALL_PROXY``, or a macOS or Windows system proxy); boxes are then reached by
        name. Set it False on a network that cannot reach IPv4 addresses."""
        self._core = Core(
            resolve_config(
                api_key,
                base_url,
                max_retries,
                retry_base_delay_s=retry_base_delay_s,
                retry_max_delay_s=retry_max_delay_s,
                poll_interval_s=poll_interval_s,
                poll_max_interval_s=poll_max_interval_s,
                pty_base_delay_s=pty_base_delay_s,
                pty_max_delay_s=pty_max_delay_s,
                # The SDK owns the dial only on its own client (rule 14).
                direct_connect=direct_connect and http_client is None,
            )
        )
        self._transport = HttpxSyncTransport(http_client)
        self.sandboxes = Sandboxes(self)
        self.account = Account(self)

    def _run(self, op: Op[T]) -> T:
        return run_sync(self._transport, op)

    def _stream(self, op: StreamOp) -> Iterator[Any]:
        return stream_sync(self._transport, op)

    def sandbox(self, sandbox_id: str) -> Sandbox:
        """A handle on a box by id. Makes no request."""
        return Sandbox(self, sandbox_id, None)

    def close(self) -> None:
        """Release HTTP connections."""
        self._transport.close()

    def __enter__(self) -> Zipbox:
        return self

    def __exit__(
        self,
        exc_type: type[BaseException] | None,
        exc: BaseException | None,
        tb: TracebackType | None,
    ) -> None:
        self.close()


class Sandboxes:
    """Box lifecycle: ``zb.sandboxes``."""

    def __init__(self, client: Zipbox) -> None:
        self._client = client

    def create(
        self,
        *,
        name: str | None = None,
        tier: Tier | None = None,
        machine_size: MachineSize | None = None,
        ssh_public_key: str | None = None,
        mailbox: bool | None = None,
        private: bool | None = None,
        image_url: str | None = None,
        delete_at: datetime | str | None = None,
        ttl_seconds: int | None = None,
    ) -> Sandbox:
        """Create a box and return it once it is ready (no deadline): at once when the
        server bound a booted machine inside the request.

        ``mailbox=True`` creates the box's mailbox now; by default it is created
        the first time the box uses mail. ``private=True`` creates it private
        ("tailnet only"): it is never public, and a private box is not ready until
        it joins your tailnet, so this returns once it is running with its key. Call
        ``box.tailscale.connect(auth_key)`` next. ``image_url`` sets the box's card image
        on the dashboard: a dashboard icon path (``/profile-icon/profile-icon-001.svg``
        to ``-100.svg``) or the URL of an image you uploaded on the dashboard
        (``https://imagedelivery.net/…``); any other URL is refused (400). By default
        the box has none.

        ``delete_at`` (a datetime, sent as ISO 8601, or an ISO 8601 string sent as it
        is) or ``ttl_seconds`` sets a delete deadline: at that time the server deletes
        the box (within a minute), permanently as ``delete`` does, with no client
        connected, and nothing is billed after it. Give one, not both
        (``invalid_request``): at least 60 s and at most 365 days ahead.
        """
        detail = self._client._run(
            self._client._core.create(
                name=name,
                tier=tier,
                machine_size=machine_size,
                ssh_public_key=ssh_public_key,
                mailbox=mailbox,
                private=private,
                image_url=image_url,
                delete_at=delete_at,
                ttl_seconds=ttl_seconds,
            )
        )
        return Sandbox(self._client, detail.id, detail)

    def get_or_create(
        self,
        name: str,
        *,
        tier: Tier | None = None,
        machine_size: MachineSize | None = None,
        ssh_public_key: str | None = None,
        mailbox: bool | None = None,
        private: bool | None = None,
        image_url: str | None = None,
        delete_at: datetime | str | None = None,
        ttl_seconds: int | None = None,
    ) -> Sandbox:
        """Return the live box named ``name`` (resuming it if paused), or create it with
        these options.

        The options (preset or size, SSH key, mailbox, private, image, delete deadline) apply only
        when a box is created. A box that already has this name is returned as it is,
        even when it differs (another size or no deadline): that is not an
        error and nothing is resized or armed. Check ``box.info.machine_size`` and call
        ``preview_resize``, or ``set_deadline``, if it matters.
        """
        detail = self._client._run(
            self._client._core.get_or_create(
                name,
                tier=tier,
                machine_size=machine_size,
                ssh_public_key=ssh_public_key,
                mailbox=mailbox,
                private=private,
                image_url=image_url,
                delete_at=delete_at,
                ttl_seconds=ttl_seconds,
            )
        )
        return Sandbox(self._client, detail.id, detail)

    def list(self) -> list[SandboxInfo]:
        """Every box on the account."""
        return self._client._run(self._client._core.list_sandboxes())

    def get(self, sandbox_id: str) -> Sandbox:
        """One box, with its current detail."""
        detail = self._client._run(self._client._core.get(sandbox_id))
        return Sandbox(self._client, sandbox_id, detail)

    def pause(self, sandbox_id: str) -> Sandbox:
        """Pause a box and return it paused: nothing is billed while it is paused, and
        ``resume`` brings it back with its files and installed software.

        Returns at once when the server answers with the paused box, else waits for the
        Pause to take effect (no deadline). A box that reads running again (the Pause
        was cancelled) raises ``conflict``.
        """
        detail = self._client._run(self._client._core.pause(sandbox_id))
        return Sandbox(self._client, sandbox_id, detail)

    def resume(self, sandbox_id: str) -> Sandbox:
        """Resume a paused box and return it ready; a ``stopping`` one is resumed once
        its Pause lands. Returns at once when the server answers with the ready box,
        else waits as ``wait_ready`` does (402 ``insufficient_credits`` when dry)."""
        detail = self._client._run(self._client._core.resume(sandbox_id))
        return Sandbox(self._client, sandbox_id, detail)

    def stop(self, sandbox_id: str) -> Sandbox:
        """Alias of ``pause``: the same request and the same result."""
        return self.pause(sandbox_id)

    def start(self, sandbox_id: str) -> Sandbox:
        """Alias of ``resume``: the same request and the same result."""
        return self.resume(sandbox_id)

    def restart(self, sandbox_id: str) -> None:
        """Hard-restart a running box; files survive."""
        self._client._run(self._client._core.lifecycle(sandbox_id, "reset"))

    def cancel_transition(self, sandbox_id: str) -> TransitionCancelOutcome:
        """Cancel the box's state change in flight and return it to where it was.

        Returns ``cleared`` (it is back already), ``cancelling`` (the host's abort is on
        its way) or ``none`` (nothing was in flight). Raises ``conflict`` with the
        reason past the point of no return.
        """
        return self._client._run(self._client._core.cancel_transition(sandbox_id))

    def fork(
        self,
        source_id: str,
        *,
        name: str,
        source_policy: ForkSourcePolicy,
        private: bool | None = None,
        tailscale_auth_key: str | None = None,
        wait: bool = True,
    ) -> Sandbox:
        """Fork a box: a new box with the source's files and settings and a new identity.

        ``name`` is the new box's permanent name (kept even if the fork is cancelled).
        ``source_policy`` is ``"require_paused"`` (a running source raises
        ``pause_required``) or ``"pause_and_resume"`` (a running source pauses for the
        capture, its sessions disconnect, and it resumes right after). The new box
        inherits the source's size; it starts public unless ``private=True`` (never
        public, reachable only from your tailnet once it joins).

        Waits (no deadline) until the new box is ready, or for a private one until it
        is running with its key; a fork that fails raises its own code
        (``copy_failed``, ``source_gone``, …) and a cancelled one ``conflict``.
        ``tailscale_auth_key`` (needs the wait) is sealed here to the new box's own
        key once it runs and never sent in the clear. ``wait=False`` returns the
        accepted box at once. Stopping the wait never stops the fork: cancel it with
        ``cancel_transition(child_id)``. Safe to retry: the request carries an
        Idempotency-Key.
        """
        detail = self._client._run(
            self._client._core.fork(
                source_id,
                name=name,
                source_policy=source_policy,
                private=private,
                tailscale_auth_key=tailscale_auth_key,
                wait=wait,
            )
        )
        return Sandbox(self._client, detail.id, detail)

    def get_fork(self, child_id: str) -> SandboxFork:
        """The fork that is making (or made) this box: its phase, source recovery, waits
        and error. ``not_found`` when the box was not made by a fork."""
        return self._client._run(self._client._core.get_fork(child_id))

    def delete(self, sandbox_id: str, *, wait: bool = True) -> None:
        """Delete a box, permanently and at once: no copy is kept and every stored
        backup of it is purged. Nothing can be recovered.

        Returns once the box is gone and its name is free for a new ``create``: at once
        when the server answers that, else it waits for the box's host to tear it down
        (no deadline). ``wait=False`` returns as soon as the delete is accepted: a box
        on a tailnet is signed out first, which takes minutes. A box that reads running
        or paused again (the delete did not take effect) raises ``conflict``.
        """
        self._client._run(self._client._core.delete(sandbox_id, wait=wait))

    def preview_resize(
        self, sandbox_id: str, *, tier: Tier | None = None, machine_size: MachineSize | None = None
    ) -> ResizePreview:
        """Preview a preset or exact shape without starting a resize."""
        return self._client._run(
            self._client._core.preview_resize(sandbox_id, tier=tier, machine_size=machine_size)
        )

    def resize(self, sandbox_id: str, confirmation: ResizeConfirmation) -> ResizeResult:
        """Submit the exact confirmation. A pending receipt has yet to commit."""
        return self._client._run(self._client._core.resize(sandbox_id, confirmation))

    def set_deadline(
        self,
        sandbox_id: str,
        *,
        delete_at: datetime | str | None = None,
        ttl_seconds: int | None = None,
    ) -> SandboxDeadline:
        """Set or move a box's delete deadline: at that time the server deletes it
        (within a minute), permanently as ``delete`` does, with no client connected,
        and nothing is billed after it. Give ``delete_at`` or ``ttl_seconds``. A
        deadline that has already passed can no longer be moved (``conflict``)."""
        return self._client._run(
            self._client._core.set_deadline(
                sandbox_id,
                delete_at=delete_at,
                ttl_seconds=ttl_seconds,
            )
        )

    def clear_deadline(self, sandbox_id: str) -> SandboxDeadline:
        """Remove a box's delete deadline; removing none is not an error. A deadline
        that has already passed can no longer be removed (``conflict``)."""
        return self._client._run(self._client._core.clear_deadline(sandbox_id))

    def wait_ready(self, sandbox_id: str) -> Sandbox:
        """Block until the box is ready (no deadline). A private box: until it is
        running with its key, since it is not ready until it joins your tailnet."""
        detail = self._client._run(self._client._core.wait_ready(sandbox_id))
        return Sandbox(self._client, sandbox_id, detail)


class Sandbox:
    """A box. Returned by ``create``, ``get``, ``get_or_create`` and ``zb.sandbox(id)``."""

    def __init__(self, client: Zipbox, sandbox_id: str, info: SandboxDetail | None) -> None:
        self._client = client
        self.id = sandbox_id
        self.info = info
        self.commands = Commands(client, sandbox_id)
        self.files = Files(client, sandbox_id)
        self.pty = PtyApi(client, sandbox_id)
        self.preview = Previews(client, sandbox_id)
        self.tailscale = Tailscale(client, sandbox_id)

    def __repr__(self) -> str:
        status = self.info.status if self.info else "?"
        return f"Sandbox(id={self.id!r}, status={status!r})"

    def refresh(self) -> SandboxDetail:
        """Re-read the box's detail."""
        self.info = self._client._run(self._client._core.get(self.id))
        return self.info

    def exec(
        self,
        cmd: CommandLine,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout_ms: int | None = None,
        user: str | None = None,
    ) -> ExecResult:
        """Run a command to completion. A string runs under ``bash -lc``; a list is argv.
        A non-zero exit is returned in ``exit_code``, never raised."""
        body = exec_body(cmd, cwd=cwd, env=env, timeout_ms=timeout_ms, user=user)
        return self._client._run(self._client._core.exec(self.id, body))

    def exec_stream(
        self,
        cmd: CommandLine,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout_ms: int | None = None,
        user: str | None = None,
    ) -> Iterator[ExecEvent]:
        """Run a command and yield its events as they happen. Leaving the loop early
        kills the command (use ``exec_background`` for one that should outlive you)."""
        body = exec_body(cmd, cwd=cwd, env=env, timeout_ms=timeout_ms, user=user)
        return self._client._stream(self._client._core.exec_events(self.id, body))

    def exec_background(
        self,
        cmd: CommandLine,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout_ms: int | None = None,
        user: str | None = None,
        stdin: bool = False,
    ) -> Command:
        """Start a command that keeps running with nobody attached; returns its handle."""
        body = exec_body(
            cmd, cwd=cwd, env=env, timeout_ms=timeout_ms, user=user, stdin=stdin or None
        )
        info = self._client._run(self._client._core.exec_background(self.id, body))
        return Command(self._client, self.id, info.id, info)

    def run_code(
        self,
        language: Language,
        code: str,
        *,
        cwd: str | None = None,
        env: Mapping[str, str] | None = None,
        timeout_ms: int | None = None,
        user: str | None = None,
    ) -> ExecResult:
        """Run a snippet with ``python3``, ``node`` (as an ES module) or ``bash``: written
        to a temp file, run through the login shell with these options, then removed."""
        options = {"cwd": cwd, "env": env, "timeout_ms": timeout_ms, "user": user}
        return self._client._run(self._client._core.run_code(self.id, language, code, options))

    def logs(
        self, since: str | None = None, lines: int | None = None, unit: str | None = None
    ) -> str:
        """The box's system journal (``journalctl``): since a time, the last ``lines``,
        one systemd ``unit``. A failed journalctl raises ``conflict``."""
        return self._client._run(self._client._core.logs(self.id, since, lines, unit))

    def ssh_info(self) -> SshInfo:
        """The direct IPv6 SSH command for this box."""
        return self._client._run(self._client._core.ssh_info(self.id))

    def screenshot(self) -> bytes:
        """A PNG of the box's desktop."""
        return self._client._run(self._client._core.screenshot(self.id))

    def pause(self) -> SandboxDetail:
        """Pause this box (nothing billed while paused) and return its detail, paused."""
        self.info = self._client._run(self._client._core.pause(self.id))
        return self.info

    def resume(self) -> SandboxDetail:
        """Resume this box and return its detail, ready; a ``stopping`` box is resumed
        once its Pause lands."""
        self.info = self._client._run(self._client._core.resume(self.id))
        return self.info

    def stop(self) -> SandboxDetail:
        """Alias of ``pause``: the same request and the same result."""
        return self.pause()

    def start(self) -> SandboxDetail:
        """Alias of ``resume``: the same request and the same result."""
        return self.resume()

    def restart(self) -> None:
        """Hard-restart this box."""
        self._client.sandboxes.restart(self.id)

    def cancel_transition(self) -> TransitionCancelOutcome:
        """Cancel this box's state change in flight (``conflict`` past the point of no return)."""
        return self._client.sandboxes.cancel_transition(self.id)

    def fork(
        self,
        *,
        name: str,
        source_policy: ForkSourcePolicy,
        private: bool | None = None,
        tailscale_auth_key: str | None = None,
        wait: bool = True,
    ) -> Sandbox:
        """Fork this box into a new one named ``name``; see ``zb.sandboxes.fork``."""
        return self._client.sandboxes.fork(
            self.id,
            name=name,
            source_policy=source_policy,
            private=private,
            tailscale_auth_key=tailscale_auth_key,
            wait=wait,
        )

    def fork_status(self) -> SandboxFork:
        """The fork that is making (or made) this box (``not_found`` if none did)."""
        return self._client.sandboxes.get_fork(self.id)

    def delete(self, *, wait: bool = True) -> None:
        """Delete this box, permanently and at once (see ``Sandboxes.delete``)."""
        self._client.sandboxes.delete(self.id, wait=wait)

    def preview_resize(
        self, *, tier: Tier | None = None, machine_size: MachineSize | None = None
    ) -> ResizePreview:
        """Preview a preset or exact shape without starting a resize."""
        return self._client.sandboxes.preview_resize(self.id, tier=tier, machine_size=machine_size)

    def resize(self, confirmation: ResizeConfirmation) -> ResizeResult:
        """Submit the exact confirmation. A pending receipt has yet to commit."""
        return self._client.sandboxes.resize(self.id, confirmation)

    def set_deadline(
        self,
        *,
        delete_at: datetime | str | None = None,
        ttl_seconds: int | None = None,
    ) -> SandboxDeadline:
        """Set or move this box's delete deadline (see ``Sandboxes.set_deadline``)."""
        return self._client.sandboxes.set_deadline(
            self.id,
            delete_at=delete_at,
            ttl_seconds=ttl_seconds,
        )

    def clear_deadline(self) -> SandboxDeadline:
        """Remove this box's delete deadline (see ``Sandboxes.clear_deadline``)."""
        return self._client.sandboxes.clear_deadline(self.id)

    def set_private(self, enabled: bool) -> None:
        """Make the box private ("tailnet only") or public again.

        Turning it on needs the box connected to your tailnet (``tailnet_not_connected``
        otherwise). A private box answers only devices on your tailnet; box calls from
        anywhere else raise ``box_private_unreachable``.
        """
        self._client._run(self._client._core.set_private(self.id, enabled))

    def wait_ready(self) -> SandboxDetail:
        """Block until the box is ready (no deadline). A private box: until it is
        running with its key, since it is not ready until it joins your tailnet."""
        self.info = self._client._run(self._client._core.wait_ready(self.id))
        return self.info


class Command:
    """A command on a box, usually started with ``exec_background``."""

    def __init__(
        self, client: Zipbox, sandbox_id: str, command_id: str, info: CommandInfo | None
    ) -> None:
        self._client = client
        self._sandbox_id = sandbox_id
        self.id = command_id
        self.info = info

    def __repr__(self) -> str:
        state = self.info.state if self.info else "?"
        return f"Command(id={self.id!r}, state={state!r})"

    def get(self) -> CommandInfo:
        """Re-read the command's record."""
        self.info = self._client._run(self._client._core.command(self._sandbox_id, self.id))
        return self.info

    def events(self, since: str | None = None) -> Iterator[ExecEvent]:
        """Replay from ``since`` (an event cursor) and follow until exit."""
        return self._client._stream(
            self._client._core.command_events(self._sandbox_id, self.id, since)
        )

    def wait(self) -> ExecResult:
        """Block until the command exits; return its full output."""
        return self._client._run(self._client._core.wait(self._sandbox_id, self.id))

    def stdin(self, data: str | bytes) -> None:
        """Write to the command's stdin (start it with ``stdin=True``)."""
        payload = data.encode() if isinstance(data, str) else data
        self._client._run(self._client._core.stdin(self._sandbox_id, self.id, payload, False))

    def close_stdin(self) -> None:
        """Close the command's stdin."""
        self._client._run(self._client._core.stdin(self._sandbox_id, self.id, b"", True))

    def signal(self, signal: Signal = "TERM") -> None:
        """Send a signal to the command."""
        self._client._run(self._client._core.signal(self._sandbox_id, self.id, signal))


class Commands:
    """Commands on one box: ``box.commands``."""

    def __init__(self, client: Zipbox, sandbox_id: str) -> None:
        self._client = client
        self._sandbox_id = sandbox_id

    def list(self) -> list[CommandInfo]:
        """Running and recently finished commands."""
        return self._client._run(self._client._core.commands(self._sandbox_id))

    def get(self, command_id: str) -> CommandInfo:
        """One command's record."""
        return self._client._run(self._client._core.command(self._sandbox_id, command_id))

    def handle(self, command_id: str) -> Command:
        """A handle on a command by id. Makes no request."""
        return Command(self._client, self._sandbox_id, command_id, None)

    def events(self, command_id: str, since: str | None = None) -> Iterator[ExecEvent]:
        """Replay from ``since`` and follow until exit."""
        return self.handle(command_id).events(since)

    def stdin(self, command_id: str, data: str | bytes) -> None:
        """Write to a command's stdin."""
        self.handle(command_id).stdin(data)

    def close_stdin(self, command_id: str) -> None:
        """Close a command's stdin."""
        self.handle(command_id).close_stdin()

    def signal(self, command_id: str, signal: Signal = "TERM") -> None:
        """Signal a command."""
        self.handle(command_id).signal(signal)


class Files:
    """Files on one box: ``box.files``. Relative paths resolve against /root/workspace."""

    def __init__(self, client: Zipbox, sandbox_id: str) -> None:
        self._client = client
        self._sandbox_id = sandbox_id

    def read(self, path: str) -> bytes:
        """A file's bytes (up to 250 MiB)."""
        return self._client._run(self._client._core.read(self._sandbox_id, path))

    def read_text(self, path: str, encoding: str = "utf-8") -> str:
        """A file decoded as text."""
        return self.read(path).decode(encoding)

    def write(self, path: str, content: str | bytes) -> None:
        """Write a file atomically (parent directory must exist)."""
        payload = content.encode() if isinstance(content, str) else content
        self._client._run(self._client._core.write(self._sandbox_id, path, payload))

    def list(self, path: str = ".") -> list[FileEntry]:
        """A directory's entries."""
        return self._client._run(self._client._core.list_files(self._sandbox_id, path))

    def stat(self, path: str) -> FileEntry:
        """One entry (``not_found`` when absent)."""
        return self._client._run(self._client._core.stat(self._sandbox_id, path))

    def mkdir(self, path: str) -> None:
        """Create a directory."""
        self._client._run(self._client._core.mutate(self._sandbox_id, "mkdir", path))

    def move(self, src: str, dst: str) -> None:
        """Move or rename."""
        self._client._run(self._client._core.mutate(self._sandbox_id, "move", src, dst))

    def copy(self, src: str, dst: str) -> None:
        """Copy a file or directory."""
        self._client._run(self._client._core.mutate(self._sandbox_id, "copy", src, dst))

    def delete(self, path: str) -> None:
        """Delete a file or directory."""
        self._client._run(self._client._core.mutate(self._sandbox_id, "delete", path))

    def upload(self, local_path: str | Path, remote_path: str) -> None:
        """Copy a local file to the box."""
        self.write(remote_path, Path(local_path).read_bytes())

    def download(self, remote_path: str, local_path: str | Path) -> None:
        """Copy a file from the box to a local path."""
        Path(local_path).write_bytes(self.read(remote_path))


class PtyApi:
    """Terminals on one box: ``box.pty``."""

    def __init__(self, client: Zipbox, sandbox_id: str) -> None:
        self._client = client
        self._sandbox_id = sandbox_id

    def create(
        self,
        *,
        cols: int | None = None,
        rows: int | None = None,
        client_label: str | None = None,
    ) -> Pty:
        """Open a new bash session; returns once the socket is up. No size = the box's
        default; ``client_label`` names this client in the box's session list."""
        return self.attach(None, cols=cols, rows=rows, client_label=client_label)

    def attach(
        self,
        session_id: str | None,
        *,
        cols: int | None = None,
        rows: int | None = None,
        client_label: str | None = None,
    ) -> Pty:
        """Re-attach a session by id (its screen is replayed)."""
        pty = Pty(
            self._client._core,
            self._client._transport,
            self._sandbox_id,
            new_state(session_id, cols, rows, client_label),
        )
        return pty._start()


class Previews:
    """Public HTTPS URLs for ports on one box: ``box.preview``."""

    def __init__(self, client: Zipbox, sandbox_id: str) -> None:
        self._client = client
        self._sandbox_id = sandbox_id

    def create(self, port: int, label: str | None = None) -> Preview:
        """Serve ``127.0.0.1:<port>`` at ``https://<label>--<name>.zbox.sh`` (a private
        box: ``https://<label>.<name>.zbox.sh``). Public, no auth."""
        return self._client._run(self._client._core.preview(self._sandbox_id, port, label))

    def remove(self, label: str) -> None:
        """Stop serving a preview, by its label (or full host)."""
        self._client._run(self._client._core.unpreview(self._sandbox_id, label))


class Tailscale:
    """The box's tailnet: ``box.tailscale``.

    The auth key is sealed on this machine to the box's own key and opened only
    inside the box; Zipbox relays ciphertext and never sees the key.
    """

    def __init__(self, client: Zipbox, sandbox_id: str) -> None:
        self._client = client
        self._sandbox_id = sandbox_id

    def __repr__(self) -> str:
        return f"Tailscale(sandbox_id={self._sandbox_id!r})"

    def status(self) -> TailscaleStatus | None:
        """The tailnet status, or None when the box never joined one."""
        return self._client._run(self._client._core.tailscale_status(self._sandbox_id))

    def connect(self, auth_key: str) -> None:
        """Join your tailnet with a one-off auth key (tailscale.com admin → Keys).

        Returns once the box has accepted the key; follow ``status()`` for the join.
        """
        self._client._run(self._client._core.tailscale_connect(self._sandbox_id, auth_key))

    def disconnect(self) -> None:
        """Leave the tailnet: the box logs out and forgets its node."""
        self._client._run(self._client._core.tailscale_disconnect(self._sandbox_id))


class Account:
    """The account: ``zb.account``."""

    def __init__(self, client: Zipbox) -> None:
        self._client = client

    def whoami(self) -> dict[str, Any]:
        """Who the key belongs to:
        ``{"userId": ..., "username": ..., "imageUrl": ..., "apiKey": {...}}``."""
        result: dict[str, Any] = self._client._run(
            self._client._core.control("GET", "/account/whoami")
        )
        return result

    def balance(self) -> dict[str, Any]:
        """Credit balance and auto top-up state."""
        result: dict[str, Any] = self._client._run(
            self._client._core.control("GET", "/billing/summary")
        )
        return result

    def usage(self) -> dict[str, Any]:
        """Recent metered usage."""
        result: dict[str, Any] = self._client._run(
            self._client._core.control("GET", "/billing/usage")
        )
        return result
