use axum::{
    Json,
    http::{HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
};
use serde::Serialize;
use utoipa::ToSchema;

/// RFC 7807 Problem Details response body.
#[derive(Debug, Serialize, ToSchema)]
pub struct ProblemDetails {
    #[serde(rename = "type")]
    pub kind: &'static str,
    pub title: &'static str,
    pub status: u16,
    pub detail: String,
}

#[derive(Debug, thiserror::Error)]
pub enum AppError {
    #[error("{0}")]
    BadRequest(String),

    #[error("Authentication required")]
    Unauthorized,

    #[error("Two-factor authentication required")]
    TotpRequired,

    #[error("Email verification required")]
    EmailNotVerified,

    #[error("{0}")]
    Forbidden(String),

    #[error("{0}")]
    NotFound(String),

    #[error("{0}")]
    Conflict(String),

    #[error("Service unavailable: {0}")]
    ServiceUnavailable(String),

    #[error("Rate limited: {0}")]
    TooManyRequests(String),

    #[error("Upstream bank error: {0}")]
    BadGateway(String),

    #[error("Database error: {0}")]
    Database(#[from] sqlx::Error),

    #[error("Internal error: {0}")]
    Internal(String),
}

impl IntoResponse for AppError {
    fn into_response(self) -> Response {
        let (status, kind, title, detail) = match &self {
            Self::BadRequest(msg) => (
                StatusCode::BAD_REQUEST,
                "https://openflow.local/errors/bad-request",
                "Bad Request",
                msg.clone(),
            ),
            Self::Unauthorized => (
                StatusCode::UNAUTHORIZED,
                "https://openflow.local/errors/unauthorized",
                "Unauthorized",
                "Authentication is required to access this resource.".to_string(),
            ),
            Self::TotpRequired => (
                StatusCode::UNAUTHORIZED,
                "https://openflow.local/errors/totp-required",
                "Two-Factor Authentication Required",
                "Please enter your 6-digit authenticator code or a recovery code.".to_string(),
            ),
            Self::EmailNotVerified => (
                StatusCode::FORBIDDEN,
                "https://openflow.local/errors/email-not-verified",
                "Email Verification Required",
                "Please verify your email address before signing in.".to_string(),
            ),
            Self::Forbidden(msg) => (
                StatusCode::FORBIDDEN,
                "https://openflow.local/errors/forbidden",
                "Forbidden",
                msg.clone(),
            ),
            Self::NotFound(msg) => (
                StatusCode::NOT_FOUND,
                "https://openflow.local/errors/not-found",
                "Not Found",
                msg.clone(),
            ),
            Self::Conflict(msg) => (
                StatusCode::CONFLICT,
                "https://openflow.local/errors/conflict",
                "Conflict",
                msg.clone(),
            ),
            Self::ServiceUnavailable(msg) => (
                StatusCode::SERVICE_UNAVAILABLE,
                "https://openflow.local/errors/service-unavailable",
                "Service Unavailable",
                msg.clone(),
            ),
            Self::TooManyRequests(msg) => (
                StatusCode::TOO_MANY_REQUESTS,
                "https://openflow.local/errors/too-many-requests",
                "Too Many Requests",
                msg.clone(),
            ),
            Self::BadGateway(msg) => (
                StatusCode::BAD_GATEWAY,
                "https://openflow.local/errors/bad-gateway",
                "Bad Gateway",
                msg.clone(),
            ),
            Self::Database(err) => {
                tracing::error!(error = %err, "Database error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "https://openflow.local/errors/internal",
                    "Internal Server Error",
                    "An unexpected database error occurred.".to_string(),
                )
            }
            Self::Internal(msg) => {
                tracing::error!(error = %msg, "Internal server error");
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    "https://openflow.local/errors/internal",
                    "Internal Server Error",
                    "An unexpected internal error occurred.".to_string(),
                )
            }
        };

        let body = ProblemDetails {
            kind,
            title,
            status: status.as_u16(),
            detail,
        };

        let mut response = (status, Json(body)).into_response();
        response.headers_mut().insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/problem+json"),
        );
        response
    }
}
