//! Refresh token rotation with reuse detection, logout, and FCM device registry (`Task 1.3`).

use std::sync::Arc;

use axum::{
    Json,
    extract::State,
    http::{HeaderMap, HeaderValue, StatusCode, header},
};
use chrono::{DateTime, Duration, Utc};
use fred::interfaces::KeysInterface;
use serde::Deserialize;
use sqlx::FromRow;
use uuid::Uuid;

use crate::{
    auth::{
        extractor::AuthUser,
        handlers::{AuthResponse, ensure_not_suspended, normalize_platform},
        jwt::{encode_access_token, generate_refresh_token, hash_token},
        repo::find_user_by_id,
    },
    config::AppEnv,
    error::AppError,
    state::AppState,
};

pub const REFRESH_COOKIE_NAME: &str = "codexter_rt";
pub const REFRESH_COOKIE_HOST_NAME: &str = "__Host-codexter_rt";

pub fn append_refresh_cookie(
    headers: &mut HeaderMap,
    token: &str,
    ttl_days: u64,
    is_prod: bool,
) {
    let max_age = ttl_days.saturating_mul(86_400);
    let cookie = if is_prod {
        format!(
            "{REFRESH_COOKIE_HOST_NAME}={token}; HttpOnly; SameSite=Lax; Path=/; Max-Age={max_age}; Secure"
        )
    } else {
        format!(
            "{REFRESH_COOKIE_NAME}={token}; HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age={max_age}"
        )
    };
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        headers.append(header::SET_COOKIE, val);
    }
}

pub fn clear_refresh_cookie(headers: &mut HeaderMap, is_prod: bool) {
    let cookie = if is_prod {
        format!("{REFRESH_COOKIE_HOST_NAME}=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0; Secure")
    } else {
        format!("{REFRESH_COOKIE_NAME}=; HttpOnly; SameSite=Lax; Path=/api/v1/auth; Max-Age=0")
    };
    if let Ok(val) = HeaderValue::from_str(&cookie) {
        headers.append(header::SET_COOKIE, val);
    }
}

fn extract_refresh_cookie(headers: &HeaderMap) -> Option<String> {
    let raw = headers.get(header::COOKIE)?.to_str().ok()?;
    for part in raw.split(';') {
        let trimmed = part.trim();
        for name in [REFRESH_COOKIE_HOST_NAME, REFRESH_COOKIE_NAME] {
            if let Some(val) = trimmed.strip_prefix(&format!("{name}="))
                && !val.trim().is_empty()
            {
                return Some(val.trim().to_string());
            }
        }
    }
    None
}

#[derive(Debug, Deserialize, Default)]
pub struct RefreshRequest {
    #[serde(default)]
    pub refresh_token: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpdateFcmRequest {
    pub fcm_token: String,
    pub platform: Option<String>,
}

#[derive(Debug, FromRow)]
struct DeviceSessionRow {
    id: Uuid,
    user_id: Uuid,
    expires_at: DateTime<Utc>,
    revoked_at: Option<DateTime<Utc>>,
}

/// Rotates an opaque refresh token for a device session (`POST /api/v1/auth/refresh`).
///
/// Security invariant: if a previously rotated/revoked refresh token is replayed,
/// ALL active device sessions for that `user_id` are immediately revoked to stop
/// token-theft escalation.
pub async fn refresh(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Option<Json<RefreshRequest>>,
) -> Result<(HeaderMap, Json<AuthResponse>), AppError> {
    let body_token = body
        .and_then(|Json(r)| r.refresh_token)
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let from_cookie = body_token.is_none();
    let token = body_token
        .or_else(|| extract_refresh_cookie(&headers))
        .ok_or_else(|| AppError::BadRequest("refresh_token is required".to_string()))?;

    let old_hash = hash_token(&token);
    let session = sqlx::query_as::<_, DeviceSessionRow>(
        "SELECT id, user_id, expires_at, revoked_at
         FROM user_devices
         WHERE refresh_token_hash = $1
         LIMIT 1",
    )
    .bind(&old_hash)
    .fetch_optional(&state.pg)
    .await?
    .ok_or_else(|| AppError::Unauthorized("invalid refresh token".to_string()))?;

    // Replay of a revoked token indicates compromise -> revoke all sessions for the user.
    if session.revoked_at.is_some() {
        revoke_all_user_devices(&state, session.user_id).await?;
        return Err(AppError::Unauthorized(
            "refresh token reuse detected; all sessions revoked".to_string(),
        ));
    }

    if session.expires_at <= Utc::now() {
        return Err(AppError::Unauthorized("refresh token expired".to_string()));
    }

    let user = find_user_by_id(&state.pg, session.user_id)
        .await?
        .ok_or_else(|| AppError::Unauthorized("user account no longer exists".to_string()))?;

    ensure_not_suspended(&user)?;

    let (new_raw, new_hash) = generate_refresh_token();
    let new_expires_at = Utc::now() + Duration::days(state.config.jwt_refresh_ttl_days as i64);

    // Atomic conditional update prevents concurrent double-spend of the same token.
    let updated = sqlx::query(
        "UPDATE user_devices
         SET refresh_token_hash = $1, last_active_at = NOW(), expires_at = $2
         WHERE id = $3 AND refresh_token_hash = $4 AND revoked_at IS NULL",
    )
    .bind(&new_hash)
    .bind(new_expires_at)
    .bind(session.id)
    .bind(&old_hash)
    .execute(&state.pg)
    .await?;

    if updated.rows_affected() == 0 {
        revoke_all_user_devices(&state, session.user_id).await?;
        return Err(AppError::Unauthorized(
            "concurrent refresh token reuse detected".to_string(),
        ));
    }

    let access_token = encode_access_token(
        user.id,
        session.id,
        &user.platform_role,
        state.config.jwt_secret.expose(),
        state.config.jwt_access_ttl_secs,
    )?;

    let mut resp_headers = HeaderMap::new();
    append_refresh_cookie(
        &mut resp_headers,
        &new_raw,
        state.config.jwt_refresh_ttl_days,
        state.config.env == AppEnv::Production,
    );

    Ok((
        resp_headers,
        Json(AuthResponse {
            access_token,
            refresh_token: if from_cookie { String::new() } else { new_raw },
            token_type: "Bearer",
            expires_in: state.config.jwt_access_ttl_secs,
            device_id: session.id,
            user: user.into(),
        }),
    ))
}

/// Revokes the caller's active device session and clears its FCM push token.
pub async fn logout(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
) -> Result<(HeaderMap, StatusCode), AppError> {
    sqlx::query(
        "UPDATE user_devices
         SET revoked_at = NOW(), fcm_token = NULL
         WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL",
    )
    .bind(auth.device_id)
    .bind(auth.user_id)
    .execute(&state.pg)
    .await?;

    // Invalidate session valid-cache and mark as revoked so bearer tokens for this device
    // are rejected immediately on the next request (AUTH-01).
    if state.valkey_initialized {
        let valid_key = format!("session:valid:{}", auth.device_id);
        let revoked_key = format!("session:revoked:{}", auth.device_id);
        let _ = state.valkey.del::<i64, _>(&valid_key).await;
        let _ = state
            .valkey
            .set::<(), _, _>(
                &revoked_key,
                "1",
                Some(fred::types::Expiration::EX(900)),
                None,
                false,
            )
            .await;
    }

    let mut resp_headers = HeaderMap::new();
    clear_refresh_cookie(&mut resp_headers, state.config.env == AppEnv::Production);
    Ok((resp_headers, StatusCode::NO_CONTENT))
}

/// Registers or updates the device's FCM push token (`PUT /api/v1/devices/fcm`).
pub async fn register_fcm(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<UpdateFcmRequest>,
) -> Result<StatusCode, AppError> {
    let token = req.fcm_token.trim();
    if token.is_empty() || token.len() > 512 {
        return Err(AppError::BadRequest(
            "fcm_token must be 1-512 characters".to_string(),
        ));
    }
    let platform = req
        .platform
        .as_deref()
        .map(|p| normalize_platform(Some(p)))
        .transpose()?;

    let mut tx = state.pg.begin().await?;

    // Detach this FCM token from any older device row before binding to current device
    // (handles account switching on the same physical phone without UNIQUE violation).
    sqlx::query(
        "UPDATE user_devices
         SET fcm_token = NULL
         WHERE fcm_token = $1 AND id <> $2 AND (user_id = $3 OR revoked_at IS NOT NULL)",
    )
    .bind(token)
    .bind(auth.device_id)
    .bind(auth.user_id)
    .execute(&mut *tx)
    .await?;

    let res = if let Some(plat) = platform {
        sqlx::query(
            "UPDATE user_devices
             SET fcm_token = $1, platform = $2, last_active_at = NOW()
             WHERE id = $3 AND user_id = $4 AND revoked_at IS NULL",
        )
        .bind(token)
        .bind(plat)
        .bind(auth.device_id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?
    } else {
        sqlx::query(
            "UPDATE user_devices
             SET fcm_token = $1, last_active_at = NOW()
             WHERE id = $2 AND user_id = $3 AND revoked_at IS NULL",
        )
        .bind(token)
        .bind(auth.device_id)
        .bind(auth.user_id)
        .execute(&mut *tx)
        .await?
    };

    if res.rows_affected() == 0 {
        return Err(AppError::Unauthorized(
            "device session revoked or not found".to_string(),
        ));
    }

    tx.commit().await?;
    Ok(StatusCode::NO_CONTENT)
}

pub async fn revoke_all_user_devices(state: &AppState, user_id: Uuid) -> Result<(), AppError> {
    // Fetch all active device IDs before revoking so we can clear their Valkey caches (AUTH-01).
    let device_ids: Vec<Uuid> =
        sqlx::query_scalar("SELECT id FROM user_devices WHERE user_id = $1 AND revoked_at IS NULL")
            .bind(user_id)
            .fetch_all(&state.pg)
            .await
            .unwrap_or_default();

    sqlx::query(
        "UPDATE user_devices
         SET revoked_at = NOW(), fcm_token = NULL
         WHERE user_id = $1 AND revoked_at IS NULL",
    )
    .bind(user_id)
    .execute(&state.pg)
    .await?;

    if state.valkey_initialized && !device_ids.is_empty() {
        for device_id in device_ids {
            let valid_key = format!("session:valid:{device_id}");
            let revoked_key = format!("session:revoked:{device_id}");
            let _ = state.valkey.del::<i64, _>(&valid_key).await;
            let _ = state
                .valkey
                .set::<(), _, _>(
                    &revoked_key,
                    "1",
                    Some(fred::types::Expiration::EX(900)),
                    None,
                    false,
                )
                .await;
        }
    }

    Ok(())
}
