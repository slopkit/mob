//! `GET /health`: the liveness and readiness probe. `GET /health/changelogs`:
//! whether the Changelogs are up to date, for whatever watches the hub.

use topcoat::{
    Result,
    context::Cx,
    router::{StatusCode, route},
};

use crate::{changelog, db::db};

/// `200 ok` when the database answers, `503` otherwise.
#[route(GET)]
async fn health(cx: &Cx) -> Result<(StatusCode, &'static str)> {
    Ok(match sqlx::query("SELECT 1").execute(db(cx)).await {
        Ok(_) => (StatusCode::OK, "ok"),
        Err(error) => {
            tracing::error!(%error, "health check: database unreachable");
            (StatusCode::SERVICE_UNAVAILABLE, "database unreachable")
        }
    })
}

/// `200 ok` while every Changelog is up to date, else `503` with the stale
/// Projects and when each was last read. Apart from `/health`, so a GitLab
/// outage never restarts the hub. It gives no errors away: those can name
/// private addresses, and Admins read them on `/admin/projects`.
#[route(GET "./changelogs")]
async fn changelogs(cx: &Cx) -> Result<(StatusCode, String)> {
    let stale = changelog::stale(db(cx)).await?;
    if stale.is_empty() {
        return Ok((StatusCode::OK, "ok".to_owned()));
    }
    let list: Vec<String> = stale
        .iter()
        .map(|s| match s.since {
            Some(at) => format!("{} (last read {})", s.slug, at.format("%Y-%m-%d %H:%M UTC")),
            None => format!("{} (never read)", s.slug),
        })
        .collect();
    Ok((
        StatusCode::SERVICE_UNAVAILABLE,
        format!("stale: {}", list.join(", ")),
    ))
}

#[cfg(test)]
mod tests {
    use std::sync::Arc;

    use sqlx::PgPool;

    use crate::{
        changelog::{
            Changelogs,
            tests::{FakeGitLab, POT_FILE, age, gitlab_with_fixtures},
        },
        project, testing,
    };

    #[sqlx::test]
    async fn answers_ok_while_the_database_is_up(pool: PgPool) {
        assert_eq!(
            testing::get(&testing::router(pool), "/health").await,
            (200, "ok".into())
        );
    }

    #[sqlx::test]
    async fn answers_503_once_the_database_is_gone(pool: PgPool) {
        let router = testing::router(pool.clone());
        pool.close().await;
        assert_eq!(testing::get(&router, "/health").await.0, 503);
    }

    #[sqlx::test]
    async fn changelogs_are_ok_until_one_goes_stale(pool: PgPool) {
        let router = testing::router(pool.clone());
        let health = || testing::get(&router, "/health/changelogs");
        let pot = project::find_by_slug(&pool, "pot").await.unwrap().unwrap();
        let gitlab = gitlab_with_fixtures();
        let changelogs = Changelogs::new(Arc::new(gitlab.clone()));
        changelogs.refresh(&pool, &pot).await.unwrap();
        assert_eq!(health().await, (200, "ok".into()));

        gitlab.fail(POT_FILE, "tcp connect error: 192.0.2.10:443");
        age(&pool, 3).await;
        changelogs.refresh(&pool, &pot).await.unwrap();
        let (status, body) = health().await;
        assert_eq!(status, 503);
        assert!(body.starts_with("stale: pot (last read 20"), "{body}");
        assert!(!body.contains("192.0.2"), "{body}");
        assert_eq!(
            testing::get(&router, "/health").await.0,
            200,
            "the probe does not depend on GitLab"
        );
    }

    #[sqlx::test]
    async fn a_source_never_read_is_named(pool: PgPool) {
        let pot = project::find_by_slug(&pool, "pot").await.unwrap().unwrap();
        let gitlab = FakeGitLab::default();
        gitlab.fail(POT_FILE, "dns error");
        Changelogs::new(Arc::new(gitlab))
            .refresh(&pool, &pot)
            .await
            .unwrap();
        assert_eq!(
            testing::get(&testing::router(pool), "/health/changelogs").await,
            (503, "stale: pot (never read)".into())
        );
    }
}
