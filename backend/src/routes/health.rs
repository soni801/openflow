use axum::{Json, extract::State};
use serde::Serialize;
use utoipa::ToSchema;

use crate::{auth::AppState, error::AppError};

const CHANGELOG_MD: &str = include_str!("../../../CHANGELOG.md");

#[derive(Debug, Serialize, ToSchema)]
pub struct HealthResponse {
    pub status: &'static str,
    pub database: &'static str,
    pub version: &'static str,
}

#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
pub struct ChangelogSection {
    pub title: String,
    pub items: Vec<String>,
}

#[derive(Debug, Serialize, ToSchema, PartialEq, Eq)]
pub struct ChangelogRelease {
    pub version: String,
    pub date: String,
    pub sections: Vec<ChangelogSection>,
}

#[derive(Debug, Serialize, ToSchema)]
pub struct ChangelogResponse {
    pub version: &'static str,
    pub markdown: &'static str,
    pub releases: Vec<ChangelogRelease>,
}

pub fn parse_changelog_releases(markdown: &str) -> Vec<ChangelogRelease> {
    let mut releases: Vec<ChangelogRelease> = Vec::new();
    let mut current_release: Option<ChangelogRelease> = None;
    let mut current_section: Option<ChangelogSection> = None;

    for raw_line in markdown.lines() {
        let line = raw_line.trim();
        if let Some(rest) = line.strip_prefix("## [") {
            if let Some(sec) = current_section.take()
                && let Some(ref mut rel) = current_release
            {
                rel.sections.push(sec);
            }
            if let Some(rel) = current_release.take() {
                releases.push(rel);
            }

            if let Some((ver, tail)) = rest.split_once(']') {
                let date = tail
                    .trim()
                    .strip_prefix('-')
                    .map(str::trim)
                    .unwrap_or("")
                    .to_string();
                current_release = Some(ChangelogRelease {
                    version: ver.trim().to_string(),
                    date,
                    sections: Vec::new(),
                });
            }
        } else if let Some(sec_title) = line.strip_prefix("### ") {
            if let Some(sec) = current_section.take()
                && let Some(ref mut rel) = current_release
            {
                rel.sections.push(sec);
            }
            current_section = Some(ChangelogSection {
                title: sec_title.trim().to_string(),
                items: Vec::new(),
            });
        } else if let Some(item) = line.strip_prefix("- ")
            && let Some(ref mut sec) = current_section
        {
            sec.items.push(item.trim().to_string());
        }
    }

    if let Some(sec) = current_section.take()
        && let Some(ref mut rel) = current_release
    {
        rel.sections.push(sec);
    }
    if let Some(rel) = current_release.take() {
        releases.push(rel);
    }

    releases
}

#[utoipa::path(
    get,
    path = "/api/v1/health",
    tag = "Health",
    responses(
        (status = 200, description = "Service and database are healthy", body = HealthResponse),
        (status = 503, description = "Database is unreachable", body = crate::error::ProblemDetails)
    )
)]
pub async fn health_check(State(state): State<AppState>) -> Result<Json<HealthResponse>, AppError> {
    sqlx::query("SELECT 1")
        .execute(&state.db)
        .await
        .map_err(|e| {
            tracing::error!(error = %e, "Health check database query failed");
            AppError::ServiceUnavailable("Database is unavailable.".to_string())
        })?;

    Ok(Json(HealthResponse {
        status: "ok",
        database: "ok",
        version: env!("CARGO_PKG_VERSION"),
    }))
}

#[utoipa::path(
    get,
    path = "/api/v1/changelog",
    tag = "Health",
    responses(
        (status = 200, description = "OpenFlow version and changelog", body = ChangelogResponse)
    )
)]
pub async fn get_changelog() -> Json<ChangelogResponse> {
    Json(ChangelogResponse {
        version: env!("CARGO_PKG_VERSION"),
        markdown: CHANGELOG_MD,
        releases: parse_changelog_releases(CHANGELOG_MD),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_embedded_changelog() {
        let releases = parse_changelog_releases(CHANGELOG_MD);
        assert!(releases.len() >= 2);
        assert_eq!(releases[0].version, "0.4.0");
        assert!(!releases[0].sections.is_empty());
        assert!(releases.iter().any(|r| r.version == "0.1.0"));
    }
}
