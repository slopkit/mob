//! `/api/v1/suggestions`: list or search Suggestions (`GET`) and write one
//! (`POST`). One Suggestion, its Comments and Votes are under
//! `/api/v1/suggestions/{id}` (`suggestions::id`).

pub mod id;

use serde::Deserialize;
use serde_json::{Value, json};
use topcoat::{
    Result,
    context::Cx,
    router::{StatusCode, content::Json, query_params, request::Bytes, route},
};

use super::{Answer, allow, error, json_body, member, ok, try_answer};
use crate::{
    access::{Access, Facts, access, rule::SUGGESTION_CAP},
    analytics::{self, Event, SuggestionCreated},
    app::suggestions::{
        READ_SUGGESTIONS,
        new::{WRITE_SUGGESTION, written},
    },
    db::db,
    suggestion::{self, Draft, Filter, Origin, Sort, Status, Suggestion},
    ui::suggestion::suggestion_url,
};

/// The most a list returns.
const LIMIT_MAX: i64 = 100;

#[query_params]
pub struct ApiListQuery {
    /// Words of the title: the five best matches (what the write form
    /// suggests as similar). Other filters are ignored with it.
    pub q: Option<String>,
    /// `people` or `agents`; both when left out.
    pub from: Option<String>,
    /// `open`, `roadmap`, `shipped`, `duplicate` or `rejected`.
    pub status: Option<String>,
    /// A Project's slug.
    pub project: Option<String>,
    /// `top` (default) or `new`.
    pub sort: Option<String>,
    /// At most [`LIMIT_MAX`]; 20 by default.
    pub limit: Option<i64>,
}

/// A Suggestion as the API shows it. The description is Markdown.
pub fn suggestion_json(cx: &Cx, s: &Suggestion) -> Value {
    let base = topcoat::context::context::<crate::config::Config>(cx)
        .public_url
        .clone();
    let url = base
        .join(&suggestion_url(s.id))
        .map_or_else(|_| suggestion_url(s.id), |u| u.to_string());
    json!({
        "id": s.id,
        "url": url,
        "title": s.title,
        "body": s.body,
        "status": s.status,
        "shipped_version": s.shipped_version,
        "rejected_reason": s.rejected_reason,
        "duplicate_of": s.duplicate_of,
        "projects": s.project_slugs,
        "author": s.author_name,
        "from": s.origin().as_str(),
        "votes": s.votes,
        "comments": s.comments,
        "created_at": s.created_at,
        "updated_at": s.updated_at,
    })
}

#[route(GET)]
async fn list(cx: &Cx) -> Result<Answer> {
    try_answer!(allow(cx, READ_SUGGESTIONS, &Facts::default()).await?);
    let query = query_params::<ApiListQuery>(cx).map_err(|_| topcoat::Error::msg("bad query"))?;
    let pool = db(cx);
    let origin = match query.from.as_deref() {
        None | Some("") => None,
        Some(value) => match Origin::parse(value) {
            Some(origin) => Some(origin),
            None => {
                return Ok(error(StatusCode::BAD_REQUEST, "from is people or agents"));
            }
        },
    };
    if let Some(q) = query.q.as_deref().filter(|q| !q.trim().is_empty()) {
        let hints: Vec<Value> = suggestion::similar(pool, q, None, origin)
            .await?
            .into_iter()
            .map(|h| json!({ "id": h.id, "title": h.title, "from": h.origin().as_str(), "status": h.status, "votes": h.votes }))
            .collect();
        return Ok(ok(json!({ "suggestions": hints })));
    }
    let status = match query.status.as_deref() {
        None | Some("") => None,
        Some(value) => match Status::parse(value) {
            Some(status) => Some(status),
            None => {
                return Ok(error(
                    StatusCode::BAD_REQUEST,
                    "status is open, roadmap, shipped, duplicate or rejected",
                ));
            }
        },
    };
    let sort = match query.sort.as_deref() {
        None | Some("" | "top") => Sort::Top,
        Some("new") => Sort::New,
        Some(_) => return Ok(error(StatusCode::BAD_REQUEST, "sort is top or new")),
    };
    let filter = Filter {
        origin,
        status,
        project: query.project.clone().filter(|p| !p.is_empty()),
        sort,
    };
    let limit = query.limit.unwrap_or(20).clamp(1, LIMIT_MAX);
    let (rows, total) = suggestion::list(pool, &filter, limit).await?;
    let rows: Vec<Value> = rows.iter().map(|s| suggestion_json(cx, s)).collect();
    Ok(ok(json!({ "suggestions": rows, "total": total })))
}

#[derive(Deserialize)]
struct NewSuggestion {
    title: String,
    #[serde(default)]
    body: String,
    /// Project slugs; at least one (`other` for anything outside them).
    #[serde(default)]
    projects: Vec<String>,
}

/// Whether the actor could write a Suggestion but for the cap: allowed with
/// none written, refused with `count`.
fn capped(access: &Access, count: i64) -> bool {
    access.allows(WRITE_SUGGESTION, &written(0))
        && !access.allows(WRITE_SUGGESTION, &written(count))
}

fn limit_reached() -> Answer {
    error(
        StatusCode::FORBIDDEN,
        format!(
            "The suggestion limit is reached: a Member writes at most {SUGGESTION_CAP}, deleted ones included."
        ),
    )
}

#[route(POST)]
async fn create(cx: &Cx, bytes: Bytes) -> Result<Answer> {
    let me = try_answer!(member(cx).await?);
    let input: NewSuggestion = try_answer!(json_body(&bytes));
    let pool = db(cx);
    let count = suggestion::written_by(pool, me.id).await?;
    // The cap is a Rule of the Member's grant, not a missing scope: say so
    // instead of the generic "this API key may not do this".
    if capped(access(cx).await?, count) {
        return Ok(limit_reached());
    }
    try_answer!(allow(cx, WRITE_SUGGESTION, &written(count)).await?);
    let draft = Draft {
        title: input.title,
        body: input.body,
        projects: input.projects,
    };
    let valid = match suggestion::check(pool, &draft).await? {
        Ok(valid) => valid,
        Err(fields) => {
            return Ok((
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(json!({ "error": "The suggestion was not saved.", "fields": fields })),
            ));
        }
    };
    let access = access(cx).await?;
    let decide = |n| access.allows(WRITE_SUGGESTION, &written(n));
    // `member` took a key: nothing else signs in under /api, so what is
    // written here is an agent's.
    let Some(id) = suggestion::create(pool, me.id, Origin::Agents, &valid, decide).await? else {
        return Ok(limit_reached());
    };
    let created = SuggestionCreated {
        suggestion_id: id,
        projects: analytics::project_slugs(pool, id).await,
        title_chars: analytics::chars(&valid.title),
        body_chars: analytics::chars(&valid.body),
        images: analytics::images(&valid.body),
        nth: count + 1,
    };
    analytics::track(cx, me.id, &Event::SuggestionCreated(created));
    tracing::info!(suggestion = id, "suggestion written through the API");
    let s = suggestion::find(pool, id)
        .await?
        .ok_or_else(|| topcoat::Error::msg("the new suggestion is missing"))?;
    Ok((StatusCode::CREATED, Json(suggestion_json(cx, &s))))
}
