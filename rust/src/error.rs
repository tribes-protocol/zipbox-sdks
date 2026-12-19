//! The one error type every call returns.

use std::fmt;
use std::time::Duration;

/// Where every error code is documented.
pub const DOCS_ERRORS_URL: &str = "https://zipbox.ai/docs/errors";

/// The public error code. The code is the contract; the message is for humans.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub enum ErrorCode {
    /// The request was malformed (400, 413, 422).
    InvalidRequest,
    /// The credential is missing, wrong or deleted (401).
    Unauthorized,
    /// The credential cannot do this (403), e.g. an API key minting keys.
    Forbidden,
    /// No such box, command or file (404).
    NotFound,
    /// The account is out of credit (402).
    InsufficientCredits,
    /// The request conflicts with the current state (409).
    Conflict,
    /// Too many requests (429). Retried automatically on safe requests.
    RateLimited,
    /// The box is not running or not reachable yet.
    BoxNotRunning,
    /// The service is temporarily unavailable (5xx, network failure).
    Unavailable,
    /// The account holds 250 machine names (a deleted box keeps its name): reuse one
    /// instead of creating a new one (403). Never retried. See
    /// <https://zipbox.ai/docs/machine-limit>.
    MachineLimitReached,
    /// The box's key changed (a claim re-minted it) between reading it and sealing
    /// to it. [`crate::Tailscale::connect`] re-reads and re-seals once by itself.
    BoxKeyChanged,
    /// The box must be connected to a tailnet before it can be made private.
    TailnetNotConnected,
    /// Tailscale cannot run on a box with company egress lockdown.
    TailscaleUnavailableEgressLockdown,
    /// The box's ZipOS predates Tailscale: accept the ZipOS software update first.
    TailscaleRequiresUpdate,
    /// The box is private and this device is not on its tailnet.
    BoxPrivateUnreachable,
    /// The name asked for a new box (a fork) is already in use (409).
    NameTaken,
    /// The source is not a box a fork supports: an external, warm-pool, company or
    /// enterprise box, a disk over 300 GB or off the 20 GB steps, or a filesystem
    /// layout the copier cannot copy (409, or a fork's own error).
    SourceUnsupported,
    /// The source is busy with another state change or maintenance (409).
    SourceBusy,
    /// The source is running and the fork was sent with
    /// [`crate::ForkSourcePolicy::RequirePaused`]: fork with
    /// [`crate::ForkSourcePolicy::PauseAndResume`] to let it pause for the capture (409).
    PauseRequired,
    /// Copying the source's machine-scoped credentials needs the owner signed in to
    /// the dashboard, not an API key: fork it from the dashboard (403).
    RequiresInteractive,
    /// The `Idempotency-Key` was already used for a different request (409).
    IdempotencyMismatch,
    /// A fork's error: the source was deleted before it was captured.
    SourceGone,
    /// A fork's error: the new box reported its source's identity, so it was stopped
    /// before it served and its disk discarded.
    IdentityReused,
    /// A fork's error: the copy could not produce a verified filesystem.
    CopyFailed,
    /// A fork's error: the new box's first boot failed.
    StartFailed,
    /// A resize: no public host could hold this size even empty (409). A smaller size
    /// may fit. Never retried.
    MachineSizeUnplaceable,
    /// Stale confirmation (409). Review the refreshed preview and ask again.
    PricingRevisionStale,
}

impl ErrorCode {
    /// The wire name, e.g. `not_found`.
    pub fn as_str(self) -> &'static str {
        match self {
            ErrorCode::InvalidRequest => "invalid_request",
            ErrorCode::Unauthorized => "unauthorized",
            ErrorCode::Forbidden => "forbidden",
            ErrorCode::NotFound => "not_found",
            ErrorCode::InsufficientCredits => "insufficient_credits",
            ErrorCode::Conflict => "conflict",
            ErrorCode::RateLimited => "rate_limited",
            ErrorCode::BoxNotRunning => "box_not_running",
            ErrorCode::Unavailable => "unavailable",
            ErrorCode::MachineLimitReached => "machine_limit_reached",
            ErrorCode::BoxKeyChanged => "box_key_changed",
            ErrorCode::TailnetNotConnected => "tailnet_not_connected",
            ErrorCode::TailscaleUnavailableEgressLockdown => {
                "tailscale_unavailable_egress_lockdown"
            }
            ErrorCode::TailscaleRequiresUpdate => "tailscale_requires_update",
            ErrorCode::BoxPrivateUnreachable => "box_private_unreachable",
            ErrorCode::NameTaken => "name_taken",
            ErrorCode::SourceUnsupported => "source_unsupported",
            ErrorCode::SourceBusy => "source_busy",
            ErrorCode::PauseRequired => "pause_required",
            ErrorCode::RequiresInteractive => "requires_interactive",
            ErrorCode::IdempotencyMismatch => "idempotency_mismatch",
            ErrorCode::SourceGone => "source_gone",
            ErrorCode::IdentityReused => "identity_reused",
            ErrorCode::CopyFailed => "copy_failed",
            ErrorCode::StartFailed => "start_failed",
            ErrorCode::MachineSizeUnplaceable => "machine_size_unplaceable",
            ErrorCode::PricingRevisionStale => "pricing_revision_stale",
        }
    }

    /// Parses a wire name. Unknown names classify as [`ErrorCode::Unavailable`].
    pub fn parse(value: &str) -> ErrorCode {
        ErrorCode::known(value).unwrap_or(ErrorCode::Unavailable)
    }

    /// The code for a wire name this SDK documents; `None` for any other.
    pub(crate) fn known(value: &str) -> Option<ErrorCode> {
        Some(match value {
            "invalid_request" => ErrorCode::InvalidRequest,
            "unauthorized" => ErrorCode::Unauthorized,
            "forbidden" => ErrorCode::Forbidden,
            "not_found" => ErrorCode::NotFound,
            "insufficient_credits" => ErrorCode::InsufficientCredits,
            "conflict" => ErrorCode::Conflict,
            "rate_limited" => ErrorCode::RateLimited,
            "box_not_running" => ErrorCode::BoxNotRunning,
            "machine_limit_reached" => ErrorCode::MachineLimitReached,
            "box_key_changed" => ErrorCode::BoxKeyChanged,
            "tailnet_not_connected" => ErrorCode::TailnetNotConnected,
            "tailscale_unavailable_egress_lockdown" => {
                ErrorCode::TailscaleUnavailableEgressLockdown
            }
            "tailscale_requires_update" => ErrorCode::TailscaleRequiresUpdate,
            "box_private_unreachable" => ErrorCode::BoxPrivateUnreachable,
            "name_taken" => ErrorCode::NameTaken,
            "source_unsupported" => ErrorCode::SourceUnsupported,
            "source_busy" => ErrorCode::SourceBusy,
            "pause_required" => ErrorCode::PauseRequired,
            "requires_interactive" => ErrorCode::RequiresInteractive,
            "idempotency_mismatch" => ErrorCode::IdempotencyMismatch,
            "source_gone" => ErrorCode::SourceGone,
            "identity_reused" => ErrorCode::IdentityReused,
            "copy_failed" => ErrorCode::CopyFailed,
            "start_failed" => ErrorCode::StartFailed,
            "machine_size_unplaceable" => ErrorCode::MachineSizeUnplaceable,
            "pricing_revision_stale" => ErrorCode::PricingRevisionStale,
            _ => return None,
        })
    }

    /// The code for an HTTP status that carried no error envelope.
    pub fn for_status(status: u16) -> ErrorCode {
        match status {
            400 | 413 | 422 => ErrorCode::InvalidRequest,
            401 => ErrorCode::Unauthorized,
            402 => ErrorCode::InsufficientCredits,
            403 => ErrorCode::Forbidden,
            404 => ErrorCode::NotFound,
            409 => ErrorCode::Conflict,
            429 => ErrorCode::RateLimited,
            502 => ErrorCode::BoxNotRunning,
            s if s >= 500 => ErrorCode::Unavailable,
            _ => ErrorCode::InvalidRequest,
        }
    }

    /// Whether the same request may succeed later.
    pub fn is_retryable(self) -> bool {
        matches!(
            self,
            ErrorCode::RateLimited | ErrorCode::Unavailable | ErrorCode::BoxNotRunning
        )
    }
}

impl fmt::Display for ErrorCode {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.as_str())
    }
}

/// A failed call. A command that exits non-zero is a result, never an `Error`.
#[derive(Debug, thiserror::Error)]
#[error("{code}: {message}")]
pub struct Error {
    /// The public error code.
    pub code: ErrorCode,
    /// The HTTP status, when the failure came from a response.
    pub status: Option<u16>,
    /// Human-readable detail.
    pub message: String,
    /// The server's request id, when it sent one.
    pub request_id: Option<String>,
    /// Whether the same request may succeed later.
    pub retryable: bool,
    /// How long the server asked the caller to wait.
    pub retry_after: Option<Duration>,
    /// `https://zipbox.ai/docs/errors#<code>`.
    pub docs_url: String,
    /// Server preview after a stale confirmation.
    pub preview: Option<Box<crate::ResizePreview>>,
    /// The underlying transport or decoding error, if any.
    #[source]
    pub source: Option<Box<dyn std::error::Error + Send + Sync>>,
}

impl Error {
    /// An error with a code and message and nothing else.
    pub fn new(code: ErrorCode, message: impl Into<String>) -> Error {
        Error {
            code,
            status: None,
            message: message.into(),
            request_id: None,
            retryable: code.is_retryable(),
            retry_after: None,
            docs_url: docs_url(code),
            preview: None,
            source: None,
        }
    }

    pub(crate) fn transport(err: impl std::error::Error + Send + Sync + 'static) -> Error {
        let mut e = Error::new(ErrorCode::Unavailable, err.to_string());
        e.source = Some(Box::new(err));
        e
    }

    pub(crate) fn decode(err: impl std::error::Error + Send + Sync + 'static) -> Error {
        let mut e = Error::new(
            ErrorCode::Unavailable,
            format!("unexpected response: {err}"),
        );
        e.retryable = false;
        e.source = Some(Box::new(err));
        e
    }

    /// Builds the error for a non-2xx response body.
    pub(crate) fn from_response(status: u16, retry_after: Option<Duration>, body: &[u8]) -> Error {
        let parsed: Option<serde_json::Value> = serde_json::from_slice(body).ok();
        if let Some(envelope) = parsed
            .as_ref()
            .and_then(|v| v.get("error"))
            .filter(|e| e.is_object())
        {
            // A code from a later server maps by status, as in every SDK.
            let code = envelope
                .get("code")
                .and_then(|c| c.as_str())
                .and_then(ErrorCode::known)
                .unwrap_or_else(|| ErrorCode::for_status(status));
            // Retry-After wins over the envelope's hint, as in every SDK.
            let retry_after = retry_after.or_else(|| {
                envelope
                    .get("retryAfterMs")
                    .and_then(|v| v.as_u64())
                    .map(Duration::from_millis)
            });
            return Error {
                code,
                status: Some(status),
                message: envelope
                    .get("message")
                    .and_then(|m| m.as_str())
                    .unwrap_or("")
                    .to_string(),
                request_id: envelope
                    .get("requestId")
                    .and_then(|r| r.as_str())
                    .map(str::to_string),
                retryable: envelope
                    .get("retryable")
                    .and_then(|r| r.as_bool())
                    .unwrap_or_else(|| code.is_retryable()),
                retry_after,
                preview: envelope
                    .get("preview")
                    .and_then(|v| serde_json::from_value(v.clone()).ok()),
                docs_url: envelope
                    .get("docsUrl")
                    .and_then(|d| d.as_str())
                    .map(str::to_string)
                    .unwrap_or_else(|| docs_url(code)),
                source: None,
            };
        }
        let code = ErrorCode::for_status(status);
        let message = parsed
            .as_ref()
            .and_then(|v| v.get("error"))
            .and_then(|e| e.as_str())
            .map(str::to_string)
            .unwrap_or_else(|| String::from_utf8_lossy(body).trim().to_string());
        Error {
            code,
            status: Some(status),
            message,
            request_id: None,
            retryable: code.is_retryable(),
            retry_after,
            docs_url: docs_url(code),
            preview: None,
            source: None,
        }
    }
}

fn docs_url(code: ErrorCode) -> String {
    format!("{DOCS_ERRORS_URL}#{}", code.as_str())
}

/// `Result<T, zipbox::Error>`.
pub type Result<T> = std::result::Result<T, Error>;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_statuses() {
        assert_eq!(ErrorCode::for_status(413), ErrorCode::InvalidRequest);
        assert_eq!(ErrorCode::for_status(402), ErrorCode::InsufficientCredits);
        assert_eq!(ErrorCode::for_status(502), ErrorCode::BoxNotRunning);
        assert_eq!(ErrorCode::for_status(503), ErrorCode::Unavailable);
    }

    #[test]
    fn parses_envelope_and_legacy_bodies() {
        let e = Error::from_response(
            429,
            None,
            br#"{"error":{"code":"rate_limited","message":"slow","requestId":"r","retryable":true,"retryAfterMs":1500,"docsUrl":"https://zipbox.ai/docs/errors#rate_limited"}}"#,
        );
        assert_eq!(e.code, ErrorCode::RateLimited);
        assert_eq!(e.retry_after, Some(Duration::from_millis(1500)));
        assert_eq!(e.request_id.as_deref(), Some("r"));
        let legacy = Error::from_response(404, None, br#"{"error":"no such file"}"#);
        assert_eq!(legacy.code, ErrorCode::NotFound);
        assert_eq!(legacy.message, "no such file");
        assert_eq!(legacy.docs_url, "https://zipbox.ai/docs/errors#not_found");
    }

    #[test]
    fn tailscale_codes_round_trip_and_are_not_retried() {
        for code in [
            ErrorCode::BoxKeyChanged,
            ErrorCode::TailnetNotConnected,
            ErrorCode::TailscaleUnavailableEgressLockdown,
            ErrorCode::TailscaleRequiresUpdate,
            ErrorCode::BoxPrivateUnreachable,
        ] {
            assert_eq!(ErrorCode::parse(code.as_str()), code);
            assert!(!code.is_retryable());
        }
    }

    #[test]
    fn fork_codes_round_trip_and_are_not_retried() {
        for code in [
            ErrorCode::NameTaken,
            ErrorCode::SourceUnsupported,
            ErrorCode::SourceBusy,
            ErrorCode::PauseRequired,
            ErrorCode::RequiresInteractive,
            ErrorCode::IdempotencyMismatch,
            ErrorCode::SourceGone,
            ErrorCode::IdentityReused,
            ErrorCode::CopyFailed,
            ErrorCode::StartFailed,
        ] {
            assert_eq!(ErrorCode::parse(code.as_str()), code);
            assert!(!code.is_retryable());
        }
    }

    #[test]
    fn machine_limit_code_is_kept_and_not_retried() {
        assert_eq!(
            ErrorCode::parse("machine_limit_reached"),
            ErrorCode::MachineLimitReached
        );
        assert_eq!(
            ErrorCode::MachineLimitReached.as_str(),
            "machine_limit_reached"
        );
        assert!(!ErrorCode::MachineLimitReached.is_retryable());
        let e = Error::from_response(
            403,
            None,
            br#"{"error":{"code":"machine_limit_reached","message":"limit of 250 machines","requestId":"r"}}"#,
        );
        assert_eq!(e.code, ErrorCode::MachineLimitReached);
        assert_eq!(e.status, Some(403));
        assert!(!e.retryable);
        assert_eq!(
            e.docs_url,
            "https://zipbox.ai/docs/errors#machine_limit_reached"
        );
    }
}
