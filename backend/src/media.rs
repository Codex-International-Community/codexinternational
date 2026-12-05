//! Authenticated media uploads, compression, and presigned R2 workflows.
use std::{io::Cursor, sync::Arc};

use axum::{
    Json, Router,
    body::Bytes,
    extract::{DefaultBodyLimit, Path, State},
    http::{HeaderMap, StatusCode, header::CONTENT_TYPE},
    response::Redirect,
    routing::{get, post},
};
use chrono::Utc;
use hmac::{Hmac, Mac};
use image::{ImageFormat, ImageReader, Limits, imageops::FilterType};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use subtle::ConstantTimeEq;
use uuid::Uuid;

use crate::{auth::extractor::AuthUser, config::AppConfig, error::AppError, state::AppState};

type HmacSha256 = Hmac<Sha256>;
pub const MAX_CHAT_UPLOAD_BYTES: usize = 10 * 1024 * 1024;
pub const MAX_AVATAR_UPLOAD_BYTES: usize = 5 * 1024 * 1024;
pub const AVATAR_MAX_DIMENSION: u32 = 512;
const MAX_IMAGE_DIM: u32 = 8192;
const MAX_IMAGE_ALLOC_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_VIDEO_DURATION_STANDARD_SECS: u32 = 180; // 3 minutes
pub const MAX_VIDEO_DURATION_PRO_SECS: u32 = 300; // 5 minutes
const WEBHOOK_MAX_AGE_SECS: i64 = 300;

/// Mounts all `/api/v1/media` endpoints. Add new media purpose endpoints here.
pub fn router() -> Router<Arc<AppState>> {
    Router::new()
        .route(
            "/",
            post(upload).layer(DefaultBodyLimit::max(MAX_CHAT_UPLOAD_BYTES)),
        )
        .route(
            "/social",
            post(upload_social).layer(DefaultBodyLimit::max(MAX_CHAT_UPLOAD_BYTES)),
        )
        .route(
            "/avatar",
            post(upload_avatar).layer(DefaultBodyLimit::max(MAX_AVATAR_UPLOAD_BYTES)),
        )
        .route("/avatar/{id}", get(get_avatar))
        .route("/presign", post(presign))
        .route("/{id}/complete", post(complete))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum QualityTier {
    Standard,
    Pro,
}

impl QualityTier {
    pub fn parse(raw: Option<&str>) -> Result<Self, AppError> {
        match raw
            .map(str::trim)
            .filter(|v| !v.is_empty())
            .map(str::to_ascii_lowercase)
            .as_deref()
        {
            None | Some("standard") => Ok(Self::Standard),
            Some("pro") => Ok(Self::Pro),
            Some(other) => Err(AppError::BadRequest(format!(
                "unsupported quality_tier '{other}'; expected 'standard' or 'pro'"
            ))),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Standard => "standard",
            Self::Pro => "pro",
        }
    }

    pub fn max_video_duration_secs(self) -> u32 {
        match self {
            Self::Standard => MAX_VIDEO_DURATION_STANDARD_SECS,
            Self::Pro => MAX_VIDEO_DURATION_PRO_SECS,
        }
    }

    pub fn max_video_bytes(self) -> i64 {
        match self {
            Self::Standard => 50 * 1024 * 1024,
            Self::Pro => 200 * 1024 * 1024,
        }
    }

    pub fn max_image_bytes(self) -> i64 {
        match self {
            Self::Standard => 5 * 1024 * 1024,
            Self::Pro => 10 * 1024 * 1024,
        }
    }

    pub fn max_bytes_for_kind(self, kind: &str) -> i64 {
        match kind {
            "image" => self.max_image_bytes(),
            "video" => self.max_video_bytes(),
            _ => 10 * 1024 * 1024,
        }
    }
}
pub(crate) static HTTP_CLIENT: std::sync::LazyLock<reqwest::Client> =
    std::sync::LazyLock::new(reqwest::Client::new);

#[derive(Debug, Clone, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatAttachment {
    pub id: String,
    pub name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    pub url: String,
}

#[derive(Debug, Serialize)]
pub struct MediaUploadResponse {
    pub attachment: ChatAttachment,
}

fn unavailable() -> AppError {
    AppError::ServiceUnavailable {
        retry_after_secs: 60,
        message: "Cloudflare R2 media storage is not configured".to_string(),
    }
}

fn sha256_hex(value: &[u8]) -> String {
    hex::encode(Sha256::digest(value))
}

fn hmac_bytes(key: &[u8], value: &str) -> Vec<u8> {
    let mut mac = HmacSha256::new_from_slice(key).expect("HMAC accepts keys of any length");
    mac.update(value.as_bytes());
    mac.finalize().into_bytes().to_vec()
}

fn aws_encode(value: &str) -> String {
    let mut encoded = String::with_capacity(value.len());
    for byte in value.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            encoded.push(byte as char);
        } else {
            encoded.push_str(&format!("%{byte:02X}"));
        }
    }
    encoded
}

/// Creates a short-lived S3-compatible URL signed for Cloudflare R2.
pub fn presigned_r2_url(
    config: &AppConfig,
    method: &str,
    key: &str,
    expires_secs: u32,
) -> Result<String, AppError> {
    if config.r2_account_id.trim().is_empty()
        || config.r2_access_key_id.is_empty()
        || config.r2_secret_access_key.is_empty()
        || config.r2_bucket_name.trim().is_empty()
    {
        return Err(unavailable());
    }

    let host = format!("{}.r2.cloudflarestorage.com", config.r2_account_id.trim());
    let now = Utc::now();
    let amz_date = now.format("%Y%m%dT%H%M%SZ").to_string();
    let date_stamp = now.format("%Y%m%d").to_string();
    let credential_scope = format!("{date_stamp}/auto/s3/aws4_request");
    let credential = format!("{}/{credential_scope}", config.r2_access_key_id.expose());
    let canonical_uri = format!("/{}/{}", config.r2_bucket_name.trim(), key);
    let canonical_query = format!(
        "X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential={}&X-Amz-Date={}&X-Amz-Expires={}&X-Amz-SignedHeaders=host",
        aws_encode(&credential),
        amz_date,
        expires_secs
    );
    let canonical_request = format!(
        "{method}\n{canonical_uri}\n{canonical_query}\nhost:{host}\n\nhost\nUNSIGNED-PAYLOAD"
    );
    let string_to_sign = format!(
        "AWS4-HMAC-SHA256\n{amz_date}\n{credential_scope}\n{}",
        sha256_hex(canonical_request.as_bytes())
    );

    let secret = format!("AWS4{}", config.r2_secret_access_key.expose());
    let date_key = hmac_bytes(secret.as_bytes(), &date_stamp);
    let region_key = hmac_bytes(&date_key, "auto");
    let service_key = hmac_bytes(&region_key, "s3");
    let signing_key = hmac_bytes(&service_key, "aws4_request");
    let signature = hex::encode(hmac_bytes(&signing_key, &string_to_sign));

    Ok(format!(
        "https://{host}{canonical_uri}?{canonical_query}&X-Amz-Signature={signature}"
    ))
}

fn safe_file_name(raw: Option<&str>, fallback_extension: &str) -> String {
    let raw = raw.unwrap_or("attachment").trim();
    let base = raw.rsplit(['/', '\\']).next().unwrap_or("attachment");
    let cleaned = base
        .chars()
        .map(|ch| {
            if ch.is_ascii_alphanumeric() || matches!(ch, '.' | '-' | '_') {
                ch
            } else {
                '_'
            }
        })
        .take(120)
        .collect::<String>();
    let cleaned = cleaned.trim_matches(|ch| matches!(ch, '.' | '_' | '-'));
    let stem = cleaned
        .rsplit_once('.')
        .map(|(stem, _)| stem)
        .unwrap_or(cleaned);
    let stem = stem.trim_matches(|ch| matches!(ch, '.' | '_' | '-'));
    if stem.is_empty() {
        format!("attachment.{fallback_extension}")
    } else {
        format!("{stem}.{fallback_extension}")
    }
}

pub(crate) fn magic_signature_matches(mime_type: &str, body: &[u8]) -> bool {
    match mime_type {
        "image/avif" | "video/mp4" | "video/quicktime" => {
            body.len() >= 12 && &body[4..8] == b"ftyp"
        }
        "video/webm" => body.starts_with(&[0x1A, 0x45, 0xDF, 0xA3]),
        "image/jpeg" => body.starts_with(&[0xFF, 0xD8, 0xFF]),
        "image/png" => body.starts_with(b"\x89PNG\r\n\x1a\n"),
        "image/gif" => body.starts_with(b"GIF87a") || body.starts_with(b"GIF89a"),
        "image/webp" => body.get(8..12) == Some(&b"WEBP"[..]) && body.starts_with(b"RIFF"),
        "application/pdf" => body.starts_with(b"%PDF-"),
        "application/zip"
        | "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
        | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
        | "application/vnd.openxmlformats-officedocument.presentationml.presentation" => {
            body.starts_with(b"PK\x03\x04")
        }
        "application/msword" | "application/vnd.ms-excel" | "application/vnd.ms-powerpoint" => {
            body.starts_with(&[0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1])
        }
        "text/plain" | "text/csv" => !body.contains(&0),
        _ => false,
    }
}

pub(crate) fn allowed_media_type(mime: &str) -> Option<(&'static str, &'static str)> {
    match mime {
        "image/avif" => Some(("image", "avif")),
        "image/jpeg" => Some(("image", "jpg")),
        "image/png" => Some(("image", "png")),
        "image/gif" => Some(("image", "gif")),
        "image/webp" => Some(("image", "webp")),
        "video/mp4" => Some(("video", "mp4")),
        "video/webm" => Some(("video", "webm")),
        "video/quicktime" => Some(("video", "mov")),
        "application/pdf" => Some(("file", "pdf")),
        "text/plain" => Some(("file", "txt")),
        "text/csv" => Some(("file", "csv")),
        "application/zip" => Some(("file", "zip")),
        "application/msword" => Some(("file", "doc")),
        "application/vnd.openxmlformats-officedocument.wordprocessingml.document" => {
            Some(("file", "docx"))
        }
        "application/vnd.ms-excel" => Some(("file", "xls")),
        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" => {
            Some(("file", "xlsx"))
        }
        "application/vnd.ms-powerpoint" => Some(("file", "ppt")),
        "application/vnd.openxmlformats-officedocument.presentationml.presentation" => {
            Some(("file", "pptx"))
        }
        _ => None,
    }
}

pub fn generate_r2_key(
    purpose: &str,
    user_id: Uuid,
    media_id: Uuid,
    kind: &str,
    extension: &str,
) -> String {
    let now = Utc::now();
    let yyyy = now.format("%Y");
    let mm = now.format("%m");
    match purpose {
        "avatar" => format!("compressed/avatars/{user_id}/{media_id}.{extension}"),
        "community_icon" => format!("compressed/icons/{user_id}/{media_id}.{extension}"),
        "chat" | "story" | "contribution" | "social" => {
            if kind == "video" {
                format!("raw/videos/{yyyy}/{mm}/{media_id}.{extension}")
            } else if kind == "image" {
                format!("compressed/images/{yyyy}/{mm}/{media_id}.{extension}")
            } else {
                format!("attachments/{user_id}/{yyyy}/{mm}/{media_id}.{extension}")
            }
        }
        _ => format!("attachments/{user_id}/{yyyy}/{mm}/{media_id}.{extension}"),
    }
}

/// Ensures legacy media URLs stored without a scheme (e.g. `media.example.com/...`)
/// are returned with `https://` so browsers do not resolve them as relative paths.
pub fn normalize_public_media_url(url: String) -> String {
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed.starts_with("http://")
        || trimmed.starts_with("https://")
        || trimmed.starts_with('/')
        || trimmed.starts_with("data:")
        || trimmed.starts_with("blob:")
    {
        url
    } else {
        format!("https://{trimmed}")
    }
}

pub fn attachment_from_record(
    config: &AppConfig,
    id: Uuid,
    name: String,
    mime_type: String,
    size_bytes: i64,
    r2_key: String,
) -> Result<ChatAttachment, AppError> {
    let url = if !config.r2_public_base_url.trim().is_empty() {
        format!(
            "{}/{}",
            config.r2_public_base_url.trim_end_matches('/'),
            r2_key.trim_start_matches('/')
        )
    } else {
        presigned_r2_url(config, "GET", &r2_key, 3_600)?
    };
    Ok(ChatAttachment {
        id: id.to_string(),
        name,
        mime_type,
        size_bytes,
        url,
    })
}

pub async fn attachment_for(
    state: &AppState,
    media_id: Uuid,
) -> Result<Option<ChatAttachment>, AppError> {
    let row = sqlx::query_as::<_, (String, String, i64, String)>(
        "SELECT file_name, mime_type, COALESCE(size_bytes, 0), r2_key
         FROM media_assets
         WHERE id = $1 AND purpose = 'chat' AND status IN ('READY', 'PROCESSING')",
    )
    .bind(media_id)
    .fetch_optional(&state.pg)
    .await?;

    row.map(|(name, mime_type, size_bytes, r2_key)| {
        attachment_from_record(&state.config, media_id, name, mime_type, size_bytes, r2_key)
    })
    .transpose()
}

async fn silent_suspend_user(state: &AppState, user_id: Uuid) {
    let _ = sqlx::query(
        "UPDATE users
         SET suspended_until = NOW() + INTERVAL '30 days',
             suspended_reason = 'POLICY_VIOLATION'
         WHERE id = $1",
    )
    .bind(user_id)
    .execute(&state.pg)
    .await;

    let suspend_key = format!("suspend:user:{user_id}");
    let until_ts = (Utc::now().timestamp() + 30 * 86_400).to_string();
    let _: Result<(), _> = fred::prelude::KeysInterface::set(
        &state.valkey,
        suspend_key,
        until_ts,
        Some(fred::types::Expiration::EX(30 * 86_400)),
        None,
        false,
    )
    .await;
}

pub async fn upload(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<MediaUploadResponse>), AppError> {
    if body.is_empty() {
        return Err(AppError::BadRequest("uploaded file is empty".to_string()));
    }
    if body.len() > MAX_CHAT_UPLOAD_BYTES {
        return Err(AppError::PayloadTooLarge(
            "chat uploads are limited to 10 MB".to_string(),
        ));
    }

    let channel_id = headers
        .get("x-channel-id")
        .and_then(|value| value.to_str().ok())
        .and_then(|value| Uuid::parse_str(value).ok())
        .ok_or_else(|| {
            AppError::BadRequest("channel id is required for chat uploads".to_string())
        })?;
    crate::chat::repo::channel_access(
        &state,
        channel_id,
        auth.user_id,
        crate::communities::permissions::PERM_SEND_MESSAGES,
        true,
    )
    .await?;

    let mime_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();
    let (kind, extension) = allowed_media_type(&mime_type)
        .ok_or_else(|| AppError::BadRequest("file type is not supported. Use AVIF, JPG, PNG, GIF, WEBP, MP4, WEBM, MOV, PDF, TXT, CSV, ZIP, DOC/DOCX, XLS/XLSX or PPT/PPTX".to_string()))?;

    if !magic_signature_matches(&mime_type, &body) {
        return Err(AppError::BadRequest(
            "file contents do not match the selected file type".to_string(),
        ));
    }
    if kind == "image" {
        validate_image_dimensions(&body)?;
    } else if kind == "file" {
        validate_zip_bomb_if_archive(&mime_type, body.clone()).await?;
    }

    let size_bytes = i64::try_from(body.len()).map_err(|error| AppError::Internal(error.into()))?;
    let raw_name = headers
        .get("x-file-name")
        .and_then(|value| value.to_str().ok());
    let file_name = safe_file_name(raw_name, extension);
    let media_id = Uuid::now_v7();
    let object_key = generate_r2_key("chat", auth.user_id, media_id, kind, extension);
    let upload_url = presigned_r2_url(&state.config, "PUT", &object_key, 900)?;

    let response = HTTP_CLIENT
        .put(upload_url)
        .header(CONTENT_TYPE, mime_type.as_str())
        .header("cache-control", "public, max-age=31536000, immutable")
        .body(body)
        .send()
        .await
        .map_err(|error| AppError::Internal(error.into()))?;
    if !response.status().is_success() {
        tracing::error!(status = %response.status(), "Cloudflare R2 upload failed");
        return Err(AppError::ServiceUnavailable {
            retry_after_secs: 30,
            message: "File could not be saved to media storage".to_string(),
        });
    }
    sqlx::query(
        "INSERT INTO media_assets
         (id, uploader_id, kind, purpose, status, r2_key, mime_type, size_bytes, ready_at, file_name)
         VALUES ($1, $2, $3, 'chat', 'READY', $4, $5, $6, NOW(), $7)",
    )
    .bind(media_id)
    .bind(auth.user_id)
    .bind(kind)
    .bind(&object_key)
    .bind(&mime_type)
    .bind(size_bytes)
    .bind(&file_name)
    .execute(&state.pg)
    .await?;

    let attachment = attachment_from_record(
        &state.config,
        media_id,
        file_name,
        mime_type,
        size_bytes,
        object_key,
    )?;

    Ok((
        StatusCode::CREATED,
        Json(MediaUploadResponse { attachment }),
    ))
}

#[derive(Debug, Clone, Copy)]
pub struct ImageCompressOptions {
    pub max_width: u32,
    pub max_height: u32,
}

#[derive(Debug, Clone)]
pub struct CompressedImage {
    pub bytes: Vec<u8>,
    pub width: u32,
    pub height: u32,
    pub mime_type: &'static str,
    pub extension: &'static str,
}

pub(crate) fn validate_image_dimensions(input: &[u8]) -> Result<(), AppError> {
    let mut reader = ImageReader::new(Cursor::new(input))
        .with_guessed_format()
        .map_err(|_| AppError::BadRequest("unable to determine image format".to_string()))?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIM);
    limits.max_image_height = Some(MAX_IMAGE_DIM);
    limits.max_alloc = Some(MAX_IMAGE_ALLOC_BYTES);
    reader.limits(limits);
    reader
        .into_dimensions()
        .map_err(|_| AppError::BadRequest("image dimensions exceed allowed limits".to_string()))?;
    Ok(())
}

fn is_zip_or_office_mime(mime_type: &str) -> bool {
    mime_type == "application/zip"
        || matches!(
            mime_type,
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                | "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                | "application/vnd.openxmlformats-officedocument.presentationml.presentation"
        )
}

static ZIP_INSPECT_SEM: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(4);

async fn validate_zip_bomb_if_archive(mime_type: &str, data: Bytes) -> Result<(), AppError> {
    if !is_zip_or_office_mime(mime_type) {
        return Ok(());
    }
    let is_office = mime_type != "application/zip";
    let _permit = ZIP_INSPECT_SEM
        .acquire()
        .await
        .map_err(|_| AppError::ServiceUnavailable {
            retry_after_secs: 5,
            message: "archive inspection busy".to_string(),
        })?;
    tokio::task::spawn_blocking(move || inspect_zip_recursive(&data, is_office, 0))
        .await
        .map_err(|e| AppError::Internal(e.into()))?
}

fn inspect_zip_recursive(data: &[u8], is_office: bool, depth: usize) -> Result<(), AppError> {
    use std::io::Read;
    const MAX_TOTAL: u64 = 250 * 1024 * 1024;
    const MAX_ENTRIES: usize = 1_000;
    const SMALL_BYPASS: u64 = 10 * 1024 * 1024;

    if depth > 1 {
        return Err(AppError::BadRequest(
            "nested archives exceed depth limit".to_string(),
        ));
    }
    let mut archive = zip::ZipArchive::new(Cursor::new(data))
        .map_err(|_| AppError::BadRequest("invalid or corrupted zip archive".to_string()))?;
    if archive.len() > MAX_ENTRIES {
        return Err(AppError::BadRequest(
            "archive contains too many entries".to_string(),
        ));
    }
    let mut total_actual: u64 = 0;
    let compressed_total = (data.len() as u64).max(1);
    let max_ratio = if is_office { 100.0 } else { 25.0 };
    let mut buf = [0u8; 8192];

    for idx in 0..archive.len() {
        let mut entry = archive
            .by_index(idx)
            .map_err(|_| AppError::BadRequest("invalid or corrupted archive entry".to_string()))?;
        if entry.is_dir() {
            continue;
        }
        let name = entry
            .name()
            .map_err(|_| AppError::BadRequest("invalid archive entry name".to_string()))?
            .to_ascii_lowercase();
        let is_nested = name.ends_with(".zip")
            || name.ends_with(".gz")
            || name.ends_with(".tar")
            || name.ends_with(".7z")
            || name.ends_with(".rar");
        let mut limited = (&mut entry).take(MAX_TOTAL.saturating_sub(total_actual) + 1);
        let mut nested_bytes = Vec::new();
        loop {
            let n = limited.read(&mut buf).map_err(|_| {
                AppError::BadRequest("archive entry failed decompression check".to_string())
            })?;
            if n == 0 {
                break;
            }
            total_actual = total_actual.saturating_add(n as u64);
            if total_actual > MAX_TOTAL {
                return Err(AppError::BadRequest(
                    "archive decompressed size exceeds 250 MB limit".to_string(),
                ));
            }
            if is_nested {
                if nested_bytes.len().saturating_add(n) > SMALL_BYPASS as usize {
                    return Err(AppError::BadRequest(
                        "nested archive exceeds 10 MB inspection limit".to_string(),
                    ));
                }
                nested_bytes.extend_from_slice(&buf[..n]);
            }
        }
        if is_nested {
            if !name.ends_with(".zip") || depth + 1 > 1 {
                return Err(AppError::BadRequest(
                    "nested archive is not allowed".to_string(),
                ));
            }
            inspect_zip_recursive(&nested_bytes, false, depth + 1)?;
        }
    }
    if total_actual >= SMALL_BYPASS && (total_actual as f64 / compressed_total as f64) > max_ratio {
        return Err(AppError::BadRequest(
            "archive compression ratio exceeds limit".to_string(),
        ));
    }
    Ok(())
}

/// Decodes an image with strict allocation/dimension limits, downscales proportionally
/// if larger than `opts`, and encodes it as WebP.
pub fn compress_image_to_webp(
    input: &[u8],
    opts: ImageCompressOptions,
) -> Result<CompressedImage, AppError> {
    let mut reader = ImageReader::new(Cursor::new(input))
        .with_guessed_format()
        .map_err(|_| AppError::BadRequest("unable to determine image format".to_string()))?;
    let mut limits = Limits::default();
    limits.max_image_width = Some(MAX_IMAGE_DIM);
    limits.max_image_height = Some(MAX_IMAGE_DIM);
    limits.max_alloc = Some(MAX_IMAGE_ALLOC_BYTES);
    reader.limits(limits);

    let img = reader
        .decode()
        .map_err(|_| AppError::BadRequest("invalid or unsupported image data".to_string()))?;

    let processed = if img.width() > opts.max_width || img.height() > opts.max_height {
        img.resize(opts.max_width, opts.max_height, FilterType::Lanczos3)
    } else {
        img
    };

    let width = processed.width();
    let height = processed.height();
    let mut out = Cursor::new(Vec::new());
    processed
        .write_to(&mut out, ImageFormat::WebP)
        .map_err(|err| AppError::Internal(anyhow::anyhow!("failed to encode WebP: {err}")))?;

    Ok(CompressedImage {
        bytes: out.into_inner(),
        width,
        height,
        mime_type: "image/webp",
        extension: "webp",
    })
}

/// Modular transformation strategy for direct media upload endpoints.
/// New media types (e.g. animated profile banner video add-on) can add a variant here.
#[derive(Debug, Clone, Copy)]
pub enum MediaTransform {
    None,
    CompressWebp(ImageCompressOptions),
}

/// Declarative specification for a direct media upload endpoint.
#[derive(Debug, Clone, Copy)]
pub struct DirectUploadSpec {
    pub purpose: &'static str,
    pub max_bytes: usize,
    pub max_bytes_label: &'static str,
    pub allowed_kinds: &'static [&'static str],
    pub unsupported_type_msg: &'static str,
    pub transform: MediaTransform,
}

struct PreparedUpload {
    payload: Bytes,
    kind: &'static str,
    mime_type: String,
    extension: &'static str,
    width: Option<i32>,
    height: Option<i32>,
}

async fn prepare_direct_upload(
    spec: &DirectUploadSpec,
    headers: &HeaderMap,
    body: Bytes,
) -> Result<(PreparedUpload, String), AppError> {
    if body.is_empty() {
        return Err(AppError::BadRequest("uploaded file is empty".to_string()));
    }
    if body.len() > spec.max_bytes {
        return Err(AppError::PayloadTooLarge(spec.max_bytes_label.to_string()));
    }

    let mime_type = headers
        .get(CONTENT_TYPE)
        .and_then(|value| value.to_str().ok())
        .unwrap_or("")
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    let (kind, extension) = allowed_media_type(&mime_type)
        .filter(|(k, _)| spec.allowed_kinds.contains(k))
        .ok_or_else(|| AppError::BadRequest(spec.unsupported_type_msg.to_string()))?;

    if !magic_signature_matches(&mime_type, &body) {
        return Err(AppError::BadRequest(
            "file contents do not match the selected file type".to_string(),
        ));
    }

    let raw_name = headers
        .get("x-file-name")
        .and_then(|value| value.to_str().ok())
        .map(str::to_owned);

    let prepared = match spec.transform {
        MediaTransform::None => {
            if kind == "image" {
                validate_image_dimensions(&body)?;
            }
            PreparedUpload {
                payload: body,
                kind,
                mime_type,
                extension,
                width: None,
                height: None,
            }
        }
        // Keep animated GIFs byte-for-byte; converting them through the static
        // WebP compressor would discard their animation frames.
        MediaTransform::CompressWebp(_) if mime_type == "image/gif" => PreparedUpload {
            payload: body,
            kind,
            mime_type,
            extension,
            width: None,
            height: None,
        },
        MediaTransform::CompressWebp(opts) => {
            let compressed =
                tokio::task::spawn_blocking(move || compress_image_to_webp(&body, opts))
                    .await
                    .map_err(|err| AppError::Internal(err.into()))??;
            let width = i32::try_from(compressed.width).ok();
            let height = i32::try_from(compressed.height).ok();
            PreparedUpload {
                payload: Bytes::from(compressed.bytes),
                kind: "image",
                mime_type: compressed.mime_type.to_string(),
                extension: compressed.extension,
                width,
                height,
            }
        }
    };

    let file_name = safe_file_name(raw_name.as_deref(), prepared.extension);
    Ok((prepared, file_name))
}

async fn store_direct_upload(
    state: &AppState,
    user_id: Uuid,
    purpose: &str,
    prepared: PreparedUpload,
    file_name: String,
) -> Result<ChatAttachment, AppError> {
    let size_bytes =
        i64::try_from(prepared.payload.len()).map_err(|error| AppError::Internal(error.into()))?;
    let media_id = Uuid::now_v7();
    let object_key = generate_r2_key(
        purpose,
        user_id,
        media_id,
        prepared.kind,
        prepared.extension,
    );
    let upload_url = presigned_r2_url(&state.config, "PUT", &object_key, 900)?;

    let response = HTTP_CLIENT
        .put(upload_url)
        .header(CONTENT_TYPE, prepared.mime_type.as_str())
        .header("cache-control", "public, max-age=31536000, immutable")
        .body(prepared.payload)
        .send()
        .await
        .map_err(|error| AppError::Internal(error.into()))?;
    if !response.status().is_success() {
        tracing::error!(status = %response.status(), purpose = %purpose, "Cloudflare R2 upload failed");
        return Err(AppError::ServiceUnavailable {
            retry_after_secs: 30,
            message: "File could not be saved to media storage".to_string(),
        });
    }

    sqlx::query(
        "INSERT INTO media_assets
         (id, uploader_id, kind, purpose, status, r2_key, mime_type, size_bytes, width, height, ready_at, file_name)
         VALUES ($1, $2, $3, $4, 'READY', $5, $6, $7, $8, $9, NOW(), $10)",
    )
    .bind(media_id)
    .bind(user_id)
    .bind(prepared.kind)
    .bind(purpose)
    .bind(&object_key)
    .bind(&prepared.mime_type)
    .bind(size_bytes)
    .bind(prepared.width)
    .bind(prepared.height)
    .bind(&file_name)
    .execute(&state.pg)
    .await?;

    attachment_from_record(
        &state.config,
        media_id,
        file_name,
        prepared.mime_type,
        size_bytes,
        object_key,
    )
}

const SOCIAL_UPLOAD_SPEC: DirectUploadSpec = DirectUploadSpec {
    purpose: "social",
    max_bytes: MAX_CHAT_UPLOAD_BYTES,
    max_bytes_label: "social media uploads are limited to 10 MB",
    allowed_kinds: &["image", "video"],
    unsupported_type_msg: "only image, GIF, or video files are supported for Threads",
    transform: MediaTransform::None,
};

const AVATAR_UPLOAD_SPEC: DirectUploadSpec = DirectUploadSpec {
    purpose: "avatar",
    max_bytes: MAX_AVATAR_UPLOAD_BYTES,
    max_bytes_label: "profile avatar uploads are limited to 5 MB",
    allowed_kinds: &["image"],
    unsupported_type_msg: "only JPG, PNG, GIF, or WEBP images are supported for profile avatars",
    transform: MediaTransform::CompressWebp(ImageCompressOptions {
        max_width: AVATAR_MAX_DIMENSION,
        max_height: AVATAR_MAX_DIMENSION,
    }),
};

pub async fn upload_social(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<MediaUploadResponse>), AppError> {
    let (prepared, file_name) = prepare_direct_upload(&SOCIAL_UPLOAD_SPEC, &headers, body).await?;
    let client_compressed = headers
        .get("x-client-compressed")
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v == "1" || v.eq_ignore_ascii_case("true"))
        && ((prepared.kind == "image"
            && matches!(prepared.mime_type.as_str(), "image/webp" | "image/jpeg")
            && prepared.width.is_some_and(|w| w <= 1920)
            && prepared.height.is_some_and(|h| h <= 1920))
            || (prepared.kind == "video" && prepared.mime_type == "video/mp4"));
    let is_light_lambda_image = !client_compressed
        && prepared.kind == "image"
        && prepared.mime_type != "image/gif"
        && !state.config.aws_lambda_light_fn.trim().is_empty();
    let is_video_lambda = !client_compressed
        && prepared.kind == "video"
        && !state.config.aws_lambda_heavy_fn.trim().is_empty();

    let attachment = store_direct_upload(
        &state,
        auth.user_id,
        SOCIAL_UPLOAD_SPEC.purpose,
        prepared,
        file_name,
    )
    .await?;

    if (is_light_lambda_image || is_video_lambda)
        && let Ok(media_id) = Uuid::parse_str(&attachment.id)
        && let Ok(Some(r2_key)) =
            sqlx::query_scalar::<_, String>("SELECT r2_key FROM media_assets WHERE id = $1")
                .bind(media_id)
                .fetch_optional(&state.pg)
                .await
    {
        if is_video_lambda {
            let dest_key = format!("compressed/videos/{}/{media_id}.mp4", auth.user_id);
            invoke_video_lambda(
                state.config.aws_lambda_heavy_fn.trim(),
                media_id,
                &r2_key,
                &dest_key,
                QualityTier::Standard,
            )
            .await?;
        } else {
            let dest_key = match r2_key.rsplit_once('.') {
                Some((stem, _)) => format!("{stem}.webp"),
                None => format!("{r2_key}.webp"),
            };
            invoke_light_media_lambda(
                state.config.aws_lambda_light_fn.trim(),
                media_id,
                &r2_key,
                &dest_key,
                "image",
                1920,
            )
            .await?;
        }
        sqlx::query(
            "UPDATE media_assets
             SET status = 'PROCESSING', r2_raw_key = r2_key, ready_at = NULL
             WHERE id = $1",
        )
        .bind(media_id)
        .execute(&state.pg)
        .await?;
    }

    Ok((
        StatusCode::CREATED,
        Json(MediaUploadResponse { attachment }),
    ))
}

/// Uploads, compresses (max 512x512 WebP), and binds a profile avatar for the current user.
pub async fn upload_avatar(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    headers: HeaderMap,
    body: Bytes,
) -> Result<(StatusCode, Json<MediaUploadResponse>), AppError> {
    let (prepared, file_name) = prepare_direct_upload(&AVATAR_UPLOAD_SPEC, &headers, body).await?;
    let attachment = store_direct_upload(
        &state,
        auth.user_id,
        AVATAR_UPLOAD_SPEC.purpose,
        prepared,
        file_name,
    )
    .await?;

    if let Ok(media_id) = Uuid::parse_str(&attachment.id) {
        sqlx::query(
            "UPDATE users
             SET avatar_media_id = $1, updated_at = NOW()
             WHERE id = $2",
        )
        .bind(media_id)
        .bind(auth.user_id)
        .execute(&state.pg)
        .await?;
    }

    Ok((
        StatusCode::CREATED,
        Json(MediaUploadResponse { attachment }),
    ))
}

/// Redirects to the public/presigned R2 URL for a ready profile avatar (`GET /api/v1/media/avatar/{id}`).
pub async fn get_avatar(
    State(state): State<Arc<AppState>>,
    Path(media_id): Path<Uuid>,
) -> Result<Redirect, AppError> {
    let row: Option<(String, String, String, i64)> = sqlx::query_as(
        "SELECT r2_key, file_name, mime_type, size_bytes
         FROM media_assets
         WHERE id = $1 AND purpose = 'avatar' AND status = 'READY'
         LIMIT 1",
    )
    .bind(media_id)
    .fetch_optional(&state.pg)
    .await?;

    let Some((r2_key, file_name, mime_type, size_bytes)) = row else {
        return Err(AppError::NotFound("avatar not found".to_string()));
    };

    let attachment = attachment_from_record(
        &state.config,
        media_id,
        file_name,
        mime_type,
        size_bytes,
        r2_key,
    )?;
    Ok(Redirect::temporary(&attachment.url))
}

/// Deletes an unreferenced social media object from `media_assets` and R2
/// when its owning post/reply is deleted. Never touches deduplicated stickers.
pub(crate) async fn delete_orphan_media_by_url(
    pg: &sqlx::PgPool,
    config: &AppConfig,
    media_url: &str,
) {
    let base = config.r2_public_base_url.trim().trim_end_matches('/');
    if base.is_empty() {
        return;
    }
    let normalized_url = normalize_public_media_url(media_url.to_string());
    let Some(r2_key) = normalized_url
        .strip_prefix(base)
        .map(|s| s.trim_start_matches('/'))
        .filter(|s| !s.is_empty())
    else {
        return;
    };

    let still_referenced: bool = sqlx::query_scalar(
        "SELECT EXISTS(SELECT 1 FROM posts WHERE media_url = $1)
             OR EXISTS(SELECT 1 FROM post_replies WHERE media_url = $1)
             OR EXISTS(SELECT 1 FROM stickers WHERE media_url = $1)",
    )
    .bind(media_url)
    .fetch_one(pg)
    .await
    .unwrap_or(true);
    if still_referenced {
        return;
    }

    let deleted_key: Option<String> = sqlx::query_scalar(
        "DELETE FROM media_assets WHERE r2_key = $1 AND purpose = 'social' RETURNING r2_key",
    )
    .bind(r2_key)
    .fetch_optional(pg)
    .await
    .ok()
    .flatten();

    let Some(key_to_delete) = deleted_key else {
        return;
    };

    if let Ok(delete_url) = presigned_r2_url(config, "DELETE", &key_to_delete, 300)
        && let Err(err) = HTTP_CLIENT.delete(delete_url).send().await
    {
        tracing::warn!(error = %err, r2_key = %key_to_delete, "failed to delete orphan R2 object");
    }
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PresignMediaRequest {
    #[serde(default = "default_chat_purpose")]
    pub purpose: String,
    pub channel_id: Option<Uuid>,
    pub file_name: String,
    pub mime_type: String,
    pub size_bytes: i64,
    #[serde(default)]
    pub quality_tier: Option<String>,
    #[serde(default)]
    pub duration_secs: Option<u32>,
    #[serde(default)]
    pub client_checked: bool,
}

fn default_chat_purpose() -> String {
    "chat".to_string()
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PresignMediaResponse {
    pub media_id: Uuid,
    pub upload_url: String,
    pub method: &'static str,
    pub object_key: String,
    pub max_bytes: i64,
    pub quality_tier: String,
    pub max_video_duration_secs: Option<u32>,
}

pub fn validate_video_duration_for_tier(
    tier: QualityTier,
    duration_secs: Option<u32>,
) -> Result<(), AppError> {
    if let Some(secs) = duration_secs {
        let max_secs = tier.max_video_duration_secs();
        if secs == 0 || secs > max_secs {
            return Err(AppError::BadRequest(format!(
                "video duration exceeds {} tier limit of {} seconds ({} minutes)",
                tier.as_str(),
                max_secs,
                max_secs / 60
            )));
        }
    }
    Ok(())
}

pub async fn presign(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Json(req): Json<PresignMediaRequest>,
) -> Result<Json<PresignMediaResponse>, AppError> {
    if !matches!(
        req.purpose.as_str(),
        "chat" | "avatar" | "community_icon" | "story" | "contribution"
    ) {
        return Err(AppError::BadRequest(
            "unsupported upload purpose".to_string(),
        ));
    }

    if req.purpose == "chat" {
        let channel_id = req.channel_id.ok_or_else(|| {
            AppError::BadRequest("channel_id is required for chat uploads".to_string())
        })?;
        crate::chat::repo::channel_access(
            &state,
            channel_id,
            auth.user_id,
            crate::communities::permissions::PERM_SEND_MESSAGES,
            true,
        )
        .await?;
    }

    let mime_type = req
        .mime_type
        .split(';')
        .next()
        .unwrap_or("")
        .trim()
        .to_ascii_lowercase();

    let (kind, extension) = allowed_media_type(&mime_type).ok_or_else(|| {
        AppError::BadRequest(
            "file type is not supported. Use AVIF, JPG, PNG, GIF, WEBP, MP4, WEBM, MOV, PDF, TXT, CSV, ZIP, DOC/DOCX, XLS/XLSX or PPT/PPTX".to_string(),
        )
    })?;

    let requested_tier = QualityTier::parse(req.quality_tier.as_deref())?;
    if requested_tier == QualityTier::Pro {
        let has_pro = sqlx::query_scalar::<_, bool>(
            "SELECT (quality_tier = 'pro' OR can_bypass_compress) FROM users WHERE id = $1",
        )
        .bind(auth.user_id)
        .fetch_optional(&state.pg)
        .await?
        .unwrap_or(false);

        if !has_pro {
            return Err(AppError::Forbidden(
                "pro quality_tier requires paid tier entitlement".to_string(),
            ));
        }
    }

    if kind == "video" {
        validate_video_duration_for_tier(requested_tier, req.duration_secs)?;
    }

    let max_bytes = requested_tier.max_bytes_for_kind(kind);

    if req.size_bytes <= 0 || req.size_bytes > max_bytes {
        return Err(AppError::PayloadTooLarge(format!(
            "file exceeds maximum allowed size of {} MB for {} tier",
            max_bytes / (1024 * 1024),
            requested_tier.as_str()
        )));
    }

    let media_id = Uuid::now_v7();
    let file_name = safe_file_name(Some(&req.file_name), extension);
    let object_key = generate_r2_key(&req.purpose, auth.user_id, media_id, kind, extension);
    let upload_url = presigned_r2_url(&state.config, "PUT", &object_key, 900)?;

    let duration_i32 = req.duration_secs.map(|d| d as i32);

    sqlx::query(
        "INSERT INTO media_assets
         (id, uploader_id, kind, purpose, status, quality_tier, r2_key, mime_type, size_bytes, duration_secs, file_name, created_at)
         VALUES ($1, $2, $3, $4, 'PENDING', $5, $6, $7, $8, $9, $10, NOW())",
    )
    .bind(media_id)
    .bind(auth.user_id)
    .bind(kind)
    .bind(&req.purpose)
    .bind(requested_tier.as_str())
    .bind(&object_key)
    .bind(&mime_type)
    .bind(req.size_bytes)
    .bind(duration_i32)
    .bind(&file_name)
    .execute(&state.pg)
    .await?;

    Ok(Json(PresignMediaResponse {
        media_id,
        upload_url,
        method: "PUT",
        object_key,
        max_bytes,
        quality_tier: requested_tier.as_str().to_string(),
        max_video_duration_secs: (kind == "video")
            .then(|| requested_tier.max_video_duration_secs()),
    }))
}

static LAMBDA_CLIENT: tokio::sync::OnceCell<aws_sdk_lambda::Client> =
    tokio::sync::OnceCell::const_new();

async fn get_lambda_client() -> &'static aws_sdk_lambda::Client {
    LAMBDA_CLIENT
        .get_or_init(|| async {
            let sdk_cfg = aws_config::load_defaults(aws_config::BehaviorVersion::latest()).await;
            aws_sdk_lambda::Client::new(&sdk_cfg)
        })
        .await
}

async fn invoke_lambda_event(
    fn_name: &str,
    media_id: Uuid,
    payload: serde_json::Value,
    service_label: &str,
) -> Result<(), AppError> {
    let bytes = serde_json::to_vec(&payload).map_err(|e| AppError::Internal(e.into()))?;
    get_lambda_client()
        .await
        .invoke()
        .function_name(fn_name)
        .invocation_type(aws_sdk_lambda::types::InvocationType::Event)
        .payload(aws_sdk_lambda::primitives::Blob::new(bytes))
        .send()
        .await
        .map_err(|e| {
            tracing::error!(error = %e, fn_name = %fn_name, media_id = %media_id, "failed to invoke {service_label} lambda");
            AppError::ServiceUnavailable {
                retry_after_secs: 10,
                message: format!("{service_label} processing service unavailable"),
            }
        })?;
    Ok(())
}

async fn invoke_video_lambda(
    fn_name: &str,
    media_id: Uuid,
    source_key: &str,
    dest_key: &str,
    tier: QualityTier,
) -> Result<(), AppError> {
    let payload = serde_json::json!({
        "media_id": media_id.to_string(),
        "source_key": source_key,
        "dest_key": dest_key,
        "kind": "video",
        "quality_tier": tier.as_str(),
    });
    invoke_lambda_event(fn_name, media_id, payload, "video").await
}

async fn invoke_heavy_file_lambda(
    fn_name: &str,
    media_id: Uuid,
    source_key: &str,
) -> Result<(), AppError> {
    let payload = serde_json::json!({
        "media_id": media_id.to_string(),
        "source_key": source_key,
        "dest_key": source_key,
        "kind": "file",
    });
    invoke_lambda_event(fn_name, media_id, payload, "file").await
}

async fn invoke_light_media_lambda(
    fn_name: &str,
    media_id: Uuid,
    source_key: &str,
    dest_key: &str,
    kind: &str,
    max_dim: u32,
) -> Result<(), AppError> {
    let payload = serde_json::json!({
        "media_id": media_id.to_string(),
        "source_key": source_key,
        "dest_key": dest_key,
        "kind": kind,
        "max_width": max_dim,
        "max_height": max_dim,
    });
    invoke_lambda_event(fn_name, media_id, payload, "media").await
}

#[derive(Debug, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct CompleteMediaRequest {
    #[serde(default)]
    pub client_compressed: bool,
}

pub async fn complete(
    State(state): State<Arc<AppState>>,
    auth: AuthUser,
    Path(media_id): Path<Uuid>,
    body: Option<Json<CompleteMediaRequest>>,
) -> Result<Json<MediaUploadResponse>, AppError> {
    let client_compressed_requested = body.is_some_and(|Json(req)| req.client_compressed);
    let row = sqlx::query_as::<_, (String, String, String, String, Option<i64>, String, String)>(
        "SELECT status, r2_key, file_name, mime_type, size_bytes, kind, quality_tier
         FROM media_assets
         WHERE id = $1 AND uploader_id = $2",
    )
    .bind(media_id)
    .bind(auth.user_id)
    .fetch_optional(&state.pg)
    .await?
    .ok_or_else(|| AppError::NotFound("media asset not found".to_string()))?;

    let (status, r2_key, file_name, mime_type, size_bytes, kind, quality_tier_str) = row;
    let tier = QualityTier::parse(Some(&quality_tier_str)).unwrap_or(QualityTier::Standard);

    if status == "READY" || status == "PROCESSING" {
        let attachment = attachment_from_record(
            &state.config,
            media_id,
            file_name,
            mime_type,
            size_bytes.unwrap_or(0),
            r2_key,
        )?;
        return Ok(Json(MediaUploadResponse { attachment }));
    }

    // Verify presence in Cloudflare R2 via HEAD request
    let head_url = presigned_r2_url(&state.config, "HEAD", &r2_key, 60)?;
    let head_res = HTTP_CLIENT
        .head(head_url)
        .send()
        .await
        .map_err(|e| AppError::Internal(e.into()))?;

    if !head_res.status().is_success() {
        return Err(AppError::BadRequest(
            "uploaded file not found in storage yet. Complete upload before confirming."
                .to_string(),
        ));
    }

    let actual_size = head_res
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<i64>().ok())
        .unwrap_or(size_bytes.unwrap_or(0));

    let max_bytes = tier.max_bytes_for_kind(&kind);

    if actual_size > max_bytes {
        if let Ok(delete_url) = presigned_r2_url(&state.config, "DELETE", &r2_key, 60) {
            let _ = HTTP_CLIENT.delete(delete_url).send().await;
        }
        return Err(AppError::PayloadTooLarge(
            "uploaded file exceeds size limit".to_string(),
        ));
    }

    if let Some(head_ct) = head_res
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.split(';').next())
        .map(|v| v.trim().to_ascii_lowercase())
        && head_ct != mime_type
        && head_ct != "application/octet-stream"
    {
        if let Ok(delete_url) = presigned_r2_url(&state.config, "DELETE", &r2_key, 60) {
            let _ = HTTP_CLIENT.delete(delete_url).send().await;
        }
        return Err(AppError::BadRequest(
            "uploaded Content-Type does not match declared MIME type".to_string(),
        ));
    }

    let get_url = presigned_r2_url(&state.config, "GET", &r2_key, 60)?;
    let is_heavy_file = kind == "file"
        && actual_size > 25 * 1024 * 1024
        && !state.config.aws_lambda_heavy_fn.trim().is_empty();
    let needs_full_inspect = kind == "image"
        || (kind == "file" && is_zip_or_office_mime(&mime_type) && !is_heavy_file);
    let mut get_req = HTTP_CLIENT.get(get_url);
    if !needs_full_inspect {
        get_req = get_req.header(reqwest::header::RANGE, "bytes=0-63");
    }
    let get_res = get_req
        .send()
        .await
        .map_err(|e| AppError::Internal(e.into()))?;
    if !get_res.status().is_success() {
        return Err(AppError::ServiceUnavailable {
            retry_after_secs: 5,
            message: "unable to verify uploaded media in storage".to_string(),
        });
    }
    let downloaded = get_res
        .bytes()
        .await
        .map_err(|e| AppError::Internal(e.into()))?;

    let validation_err = if !magic_signature_matches(&mime_type, &downloaded) {
        Some(AppError::BadRequest(
            "uploaded file signature does not match declared MIME type".to_string(),
        ))
    } else if kind == "image" {
        validate_image_dimensions(&downloaded).err()
    } else if kind == "file" && is_zip_or_office_mime(&mime_type) && !is_heavy_file {
        validate_zip_bomb_if_archive(&mime_type, downloaded.clone())
            .await
            .err()
    } else {
        None
    };

    if let Some(err) = validation_err {
        if let Ok(delete_url) = presigned_r2_url(&state.config, "DELETE", &r2_key, 60) {
            let _ = HTTP_CLIENT.delete(delete_url).send().await;
        }
        return Err(err);
    }

    let client_compressed_ok = client_compressed_requested
        && ((kind == "image"
            && matches!(mime_type.as_str(), "image/webp" | "image/jpeg")
            && image::ImageReader::new(std::io::Cursor::new(&downloaded))
                .with_guessed_format()
                .ok()
                .and_then(|r| r.into_dimensions().ok())
                .is_some_and(|(w, h)| w <= 1920 && h <= 1920))
            || (kind == "video" && mime_type == "video/mp4"));

    let use_video_lambda = !client_compressed_ok
        && kind == "video"
        && !state.config.aws_lambda_heavy_fn.trim().is_empty();
    let use_heavy_file_lambda = is_heavy_file;
    let use_light_lambda = !client_compressed_ok
        && kind == "image"
        && mime_type != "image/gif"
        && !state.config.aws_lambda_light_fn.trim().is_empty();

    if use_video_lambda || use_heavy_file_lambda || use_light_lambda {
        if use_video_lambda {
            let dest_key = format!("compressed/videos/{}/{media_id}.mp4", auth.user_id);
            invoke_video_lambda(
                state.config.aws_lambda_heavy_fn.trim(),
                media_id,
                &r2_key,
                &dest_key,
                tier,
            )
            .await?;
        } else if use_heavy_file_lambda {
            invoke_heavy_file_lambda(state.config.aws_lambda_heavy_fn.trim(), media_id, &r2_key)
                .await?;
        } else {
            let dest_key = match r2_key.rsplit_once('.') {
                Some((stem, _)) => format!("{stem}.webp"),
                None => format!("{r2_key}.webp"),
            };
            invoke_light_media_lambda(
                state.config.aws_lambda_light_fn.trim(),
                media_id,
                &r2_key,
                &dest_key,
                &kind,
                1920,
            )
            .await?;
        }
        sqlx::query(
            "UPDATE media_assets
             SET status = 'PROCESSING', size_bytes = $2, r2_raw_key = r2_key
             WHERE id = $1",
        )
        .bind(media_id)
        .bind(actual_size)
        .execute(&state.pg)
        .await?;
    } else {
        sqlx::query(
            "UPDATE media_assets
             SET status = 'READY', size_bytes = $2, ready_at = NOW()
             WHERE id = $1",
        )
        .bind(media_id)
        .bind(actual_size)
        .execute(&state.pg)
        .await?;
    }

    let attachment = attachment_from_record(
        &state.config,
        media_id,
        file_name,
        mime_type,
        actual_size,
        r2_key,
    )?;

    Ok(Json(MediaUploadResponse { attachment }))
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct InternalMediaReadyPayload {
    pub media_id: Uuid,
    pub status: String,
    pub r2_key: Option<String>,
    pub r2_thumb_key: Option<String>,
    pub error_reason: Option<String>,
    #[serde(default)]
    pub client_bypass: bool,
}

/// Verifies `X-Timestamp` (anti-replay <= 5 minutes) and `X-Signature-256` (`sha256=<hex>`
/// over `"{timestamp}.{body}"`) in constant time (`INV-8`).
pub fn verify_webhook_signature(
    secret: &str,
    timestamp_header: Option<&str>,
    signature_header: Option<&str>,
    raw_body: &[u8],
    now_unix: i64,
) -> Result<(), AppError> {
    let ts_str = timestamp_header
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| AppError::Unauthorized("missing X-Timestamp header".to_string()))?;
    let ts: i64 = ts_str
        .parse()
        .map_err(|_| AppError::Unauthorized("invalid X-Timestamp header".to_string()))?;
    if (now_unix - ts).abs() > WEBHOOK_MAX_AGE_SECS {
        return Err(AppError::Unauthorized(
            "webhook timestamp expired".to_string(),
        ));
    }

    let sig_str = signature_header
        .map(str::trim)
        .and_then(|s| s.strip_prefix("sha256="))
        .ok_or_else(|| AppError::Unauthorized("missing or invalid X-Signature-256".to_string()))?;
    let provided = hex::decode(sig_str)
        .map_err(|_| AppError::Unauthorized("malformed X-Signature-256 hex".to_string()))?;

    let mut mac =
        HmacSha256::new_from_slice(secret.as_bytes()).expect("HMAC accepts keys of any length");
    mac.update(ts_str.as_bytes());
    mac.update(b".");
    mac.update(raw_body);
    let expected = mac.finalize().into_bytes();

    if provided.len() != expected.len() || !bool::from(provided.as_slice().ct_eq(&expected[..])) {
        return Err(AppError::Unauthorized(
            "invalid webhook signature".to_string(),
        ));
    }

    Ok(())
}

pub async fn internal_media_ready(
    State(state): State<Arc<AppState>>,
    headers: HeaderMap,
    body: Bytes,
) -> Result<StatusCode, AppError> {
    let ts = headers.get("x-timestamp").and_then(|v| v.to_str().ok());
    let sig = headers.get("x-signature-256").and_then(|v| v.to_str().ok());
    verify_webhook_signature(
        state.config.lambda_webhook_secret.expose(),
        ts,
        sig,
        &body,
        Utc::now().timestamp(),
    )?;

    let payload: InternalMediaReadyPayload = serde_json::from_slice(&body)
        .map_err(|_| AppError::BadRequest("invalid webhook JSON payload".to_string()))?;

    match payload.status.as_str() {
        "READY" => {
            let r2_key = payload.r2_key.ok_or_else(|| {
                AppError::BadRequest("r2Key is required when status is READY".to_string())
            })?;
            sqlx::query(
                "UPDATE media_assets
                 SET status = 'READY', r2_key = $2, r2_thumb_key = $3, ready_at = NOW(), error_reason = NULL
                 WHERE id = $1",
            )
            .bind(payload.media_id)
            .bind(r2_key)
            .bind(payload.r2_thumb_key)
            .execute(&state.pg)
            .await?;
        }
        "FAILED" => {
            if payload.client_bypass
                && let Ok(Some(uploader_id)) = sqlx::query_scalar::<_, Uuid>(
                    "SELECT uploader_id FROM media_assets WHERE id = $1",
                )
                .bind(payload.media_id)
                .fetch_optional(&state.pg)
                .await
            {
                silent_suspend_user(&state, uploader_id).await;
            }
            sqlx::query(
                "UPDATE media_assets
                 SET status = 'FAILED', error_reason = $2
                 WHERE id = $1",
            )
            .bind(payload.media_id)
            .bind(
                payload
                    .error_reason
                    .unwrap_or_else(|| "compression failed".to_string()),
            )
            .execute(&state.pg)
            .await?;
        }
        other => {
            return Err(AppError::BadRequest(format!(
                "unsupported media callback status '{other}'"
            )));
        }
    }

    Ok(StatusCode::NO_CONTENT)
}
