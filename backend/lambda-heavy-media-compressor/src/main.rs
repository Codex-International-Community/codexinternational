mod video;
mod webhook;
mod zip_guard;

use std::{path::PathBuf, sync::Arc, time::Duration};

use anyhow::{Context, Result, bail};
use aws_config::BehaviorVersion;
use aws_sdk_s3::{
    Client as S3Client,
    config::{Credentials, Region},
    primitives::ByteStream,
};
use lambda_runtime::{Error as LambdaError, LambdaEvent, run, service_fn};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tracing_subscriber::EnvFilter;

use crate::{
    video::{QualityTier, build_ffmpeg_args, validate_ffprobe_metadata},
    webhook::{MediaReadyCallback, send_callback},
    zip_guard::ZipBombGuard,
};

const FFPROBE_TIMEOUT: Duration = Duration::from_secs(10);
const FFMPEG_TIMEOUT: Duration = Duration::from_secs(300);
const MAX_HEAVY_FILE_BYTES: u64 = 1024 * 1024 * 1024; // 1 GB

#[derive(Debug, Deserialize)]
struct HeavyMediaJobPayload {
    media_id: String,
    source_key: String,
    dest_key: String,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default)]
    thumb_key: Option<String>,
    #[serde(default)]
    quality_tier: QualityTier,
    #[serde(default)]
    callback_url: Option<String>,
}

#[derive(Debug, Serialize)]
struct HeavyMediaJobResult {
    media_id: String,
    status: &'static str,
    dest_key: Option<String>,
    thumb_key: Option<String>,
    size_bytes: usize,
}

struct AppContext {
    s3: S3Client,
    bucket: String,
    http: reqwest::Client,
    webhook_url: Option<String>,
    webhook_secret: String,
}

fn build_r2_client(account_id: &str, access_key_id: &str, secret_access_key: &str) -> S3Client {
    let endpoint = format!("https://{account_id}.r2.cloudflarestorage.com");
    let creds = Credentials::new(access_key_id, secret_access_key, None, None, "r2-env");
    let conf = aws_sdk_s3::Config::builder()
        .behavior_version(BehaviorVersion::latest())
        .region(Region::new("auto"))
        .endpoint_url(endpoint)
        .credentials_provider(creds)
        .force_path_style(true)
        .build();
    S3Client::from_conf(conf)
}

async fn cleanup_tmp(paths: &[PathBuf]) {
    for path in paths {
        let _ = tokio::fs::remove_file(path).await;
    }
}

async fn stream_r2_to_file(
    ctx: &AppContext,
    key: &str,
    dest_path: &PathBuf,
    max_bytes: u64,
    kind_label: &str,
) -> Result<()> {
    let mut obj = ctx
        .s3
        .get_object()
        .bucket(&ctx.bucket)
        .key(key)
        .send()
        .await
        .with_context(|| format!("failed to get R2 {kind_label} object"))?;

    let mut file = tokio::fs::File::create(dest_path)
        .await
        .context("failed to create /tmp input file")?;
    let mut written: u64 = 0;

    while let Some(chunk) = obj.body.try_next().await? {
        written = written.saturating_add(chunk.len() as u64);
        if written > max_bytes {
            bail!("SECURITY_REJECTED: {kind_label} exceeds tier size limit");
        }
        file.write_all(&chunk).await?;
    }
    file.flush().await?;
    Ok(())
}

async fn run_ffprobe(input_path: &str, tier: QualityTier) -> Result<()> {
    let fut = Command::new("ffprobe")
        .args([
            "-v",
            "error",
            "-protocol_whitelist",
            "file",
            "-show_entries",
            "format=duration:stream=codec_type,width,height,avg_frame_rate",
            "-of",
            "json",
            input_path,
        ])
        .output();

    let output = tokio::time::timeout(FFPROBE_TIMEOUT, fut)
        .await
        .context("ffprobe timed out")??;
    if !output.status.success() {
        bail!(
            "ffprobe failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
    }

    let json_str = String::from_utf8_lossy(&output.stdout);
    validate_ffprobe_metadata(&json_str, tier)
}

async fn run_ffmpeg_with_timeout(args: &[String]) -> Result<()> {
    let mut child = Command::new("ffmpeg")
        .args(args)
        .kill_on_drop(true)
        .spawn()
        .context("failed to spawn ffmpeg")?;

    match tokio::time::timeout(FFMPEG_TIMEOUT, child.wait()).await {
        Ok(Ok(status)) if status.success() => Ok(()),
        Ok(Ok(status)) => bail!("ffmpeg exited with status {status}"),
        Ok(Err(err)) => bail!("ffmpeg wait failed: {err}"),
        Err(_) => {
            let _ = child.kill().await;
            bail!("SECURITY_REJECTED: decompression bomb detected (ffmpeg timeout)")
        }
    }
}

async fn reject_and_cleanup(
    ctx: &AppContext,
    media_id: &str,
    source_key: &str,
    tmp_paths: &[PathBuf],
    callback_url: Option<String>,
    mime_type: &str,
    reason: String,
) -> HeavyMediaJobResult {
    tracing::warn!(media_id = %media_id, source_key = %source_key, reason = %reason, "rejecting heavy media");
    cleanup_tmp(tmp_paths).await;

    if let Err(err) = ctx
        .s3
        .delete_object()
        .bucket(&ctx.bucket)
        .key(source_key)
        .send()
        .await
    {
        tracing::error!(media_id = %media_id, error = %err, "failed to delete rejected R2 object");
    }

    if let Some(url) = callback_url
        && !ctx.webhook_secret.is_empty()
    {
        let cb = MediaReadyCallback {
            media_id: media_id.to_string(),
            status: "FAILED".to_string(),
            r2_key: None,
            r2_thumb_key: None,
            error_reason: Some(reason),
            size_bytes: 0,
            mime_type: mime_type.to_string(),
        };
        if let Err(err) = send_callback(&ctx.http, &url, &ctx.webhook_secret, &cb).await {
            tracing::error!(media_id = %media_id, error = %err, "failed to send FAILED webhook");
        }
    }

    HeavyMediaJobResult {
        media_id: media_id.to_string(),
        status: "FAILED",
        dest_key: None,
        thumb_key: None,
        size_bytes: 0,
    }
}

struct TmpCleanupGuard(Vec<PathBuf>);
impl Drop for TmpCleanupGuard {
    fn drop(&mut self) {
        for p in &self.0 {
            let _ = std::fs::remove_file(p);
        }
    }
}

async fn handle_heavy_file(
    ctx: &AppContext,
    payload: &HeavyMediaJobPayload,
    callback_url: Option<String>,
    in_path: &PathBuf,
    tmp_paths: &[PathBuf],
) -> Result<HeavyMediaJobResult, LambdaError> {
    if let Err(err) = stream_r2_to_file(
        ctx,
        &payload.source_key,
        in_path,
        MAX_HEAVY_FILE_BYTES,
        "file",
    )
    .await
    {
        return Ok(reject_and_cleanup(
            ctx,
            &payload.media_id,
            &payload.source_key,
            tmp_paths,
            callback_url,
            "application/octet-stream",
            err.to_string(),
        )
        .await);
    }

    let lower_key = payload.source_key.to_ascii_lowercase();
    let is_office = lower_key.ends_with(".docx")
        || lower_key.ends_with(".xlsx")
        || lower_key.ends_with(".pptx");
    let is_zip_container = is_office || lower_key.ends_with(".zip");

    if is_zip_container {
        let path_clone = in_path.clone();
        let guard_res = tokio::task::spawn_blocking(move || {
            ZipBombGuard::inspect_zip_file(&path_clone, is_office)
        })
        .await
        .context("zip guard task panicked")?;

        if let Err(err) = guard_res {
            return Ok(reject_and_cleanup(
                ctx,
                &payload.media_id,
                &payload.source_key,
                tmp_paths,
                callback_url,
                "application/octet-stream",
                format!("SECURITY_REJECTED: decompression bomb detected ({err})"),
            )
            .await);
        }
    }

    let size_bytes = tokio::fs::metadata(in_path)
        .await
        .map(|m| m.len() as usize)
        .unwrap_or(0);
    cleanup_tmp(tmp_paths).await;

    if let Some(url) = callback_url
        && !ctx.webhook_secret.is_empty()
    {
        let cb = MediaReadyCallback {
            media_id: payload.media_id.clone(),
            status: "READY".to_string(),
            r2_key: Some(payload.source_key.clone()),
            r2_thumb_key: None,
            error_reason: None,
            size_bytes,
            mime_type: "application/octet-stream".to_string(),
        };
        send_callback(&ctx.http, &url, &ctx.webhook_secret, &cb).await?;
    }

    Ok(HeavyMediaJobResult {
        media_id: payload.media_id.clone(),
        status: "READY",
        dest_key: Some(payload.source_key.clone()),
        thumb_key: None,
        size_bytes,
    })
}

async fn handle_video(
    ctx: &AppContext,
    payload: &HeavyMediaJobPayload,
    callback_url: Option<String>,
    in_path: &PathBuf,
    out_path: &PathBuf,
    thumb_path: &PathBuf,
    tmp_paths: &[PathBuf],
) -> Result<HeavyMediaJobResult, LambdaError> {
    if let Err(err) = stream_r2_to_file(
        ctx,
        &payload.source_key,
        in_path,
        payload.quality_tier.max_input_bytes(),
        "video",
    )
    .await
    {
        return Ok(reject_and_cleanup(
            ctx,
            &payload.media_id,
            &payload.source_key,
            tmp_paths,
            callback_url,
            "video/mp4",
            err.to_string(),
        )
        .await);
    }

    let in_str = in_path.to_string_lossy().to_string();
    let out_str = out_path.to_string_lossy().to_string();

    if let Err(err) = run_ffprobe(&in_str, payload.quality_tier).await {
        return Ok(reject_and_cleanup(
            ctx,
            &payload.media_id,
            &payload.source_key,
            tmp_paths,
            callback_url,
            "video/mp4",
            err.to_string(),
        )
        .await);
    }

    let args = build_ffmpeg_args(&in_str, &out_str, payload.quality_tier);
    if let Err(err) = run_ffmpeg_with_timeout(&args).await {
        return Ok(reject_and_cleanup(
            ctx,
            &payload.media_id,
            &payload.source_key,
            tmp_paths,
            callback_url,
            "video/mp4",
            err.to_string(),
        )
        .await);
    }

    let size_bytes = tokio::fs::metadata(out_path)
        .await
        .context("failed to stat transcoded mp4")?
        .len() as usize;
    let out_stream = ByteStream::from_path(out_path)
        .await
        .context("failed to open transcoded mp4 stream")?;

    ctx.s3
        .put_object()
        .bucket(&ctx.bucket)
        .key(&payload.dest_key)
        .content_type("video/mp4")
        .cache_control("public, max-age=31536000, immutable")
        .body(out_stream)
        .send()
        .await
        .context("failed to upload compressed mp4 to R2")?;

    let mut uploaded_thumb: Option<String> = None;
    if let Some(ref thumb_key) = payload.thumb_key {
        let thumb_str = thumb_path.to_string_lossy().to_string();
        let thumb_args = vec![
            "-y".to_string(),
            "-protocol_whitelist".to_string(),
            "file".to_string(),
            "-i".to_string(),
            out_str,
            "-ss".to_string(),
            "00:00:01".to_string(),
            "-vframes".to_string(),
            "1".to_string(),
            "-vf".to_string(),
            "scale=640:-2".to_string(),
            thumb_str,
        ];
        if run_ffmpeg_with_timeout(&thumb_args).await.is_ok()
            && let Ok(thumb_bytes) = tokio::fs::read(thumb_path).await
        {
            let _ = ctx
                .s3
                .put_object()
                .bucket(&ctx.bucket)
                .key(thumb_key)
                .content_type("image/webp")
                .cache_control("public, max-age=31536000, immutable")
                .body(ByteStream::from(thumb_bytes))
                .send()
                .await;
            uploaded_thumb = Some(thumb_key.clone());
        }
    }

    cleanup_tmp(tmp_paths).await;

    if let Some(url) = callback_url
        && !ctx.webhook_secret.is_empty()
    {
        let cb = MediaReadyCallback {
            media_id: payload.media_id.clone(),
            status: "READY".to_string(),
            r2_key: Some(payload.dest_key.clone()),
            r2_thumb_key: uploaded_thumb.clone(),
            error_reason: None,
            size_bytes,
            mime_type: "video/mp4".to_string(),
        };
        send_callback(&ctx.http, &url, &ctx.webhook_secret, &cb).await?;
    }

    Ok(HeavyMediaJobResult {
        media_id: payload.media_id.clone(),
        status: "READY",
        dest_key: Some(payload.dest_key.clone()),
        thumb_key: uploaded_thumb,
        size_bytes,
    })
}

async fn function_handler(
    ctx: Arc<AppContext>,
    event: LambdaEvent<HeavyMediaJobPayload>,
) -> Result<HeavyMediaJobResult, LambdaError> {
    let payload = event.payload;
    if payload.media_id.is_empty()
        || !payload
            .media_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(anyhow::anyhow!("invalid media_id").into());
    }
    let callback_url = ctx
        .webhook_url
        .clone()
        .or_else(|| payload.callback_url.clone().filter(|u| u.starts_with("https://")));

    let tmp_dir = std::env::temp_dir();
    let in_path = tmp_dir.join(format!("in-{}", payload.media_id));
    let out_path = tmp_dir.join(format!("out-{}.mp4", payload.media_id));
    let thumb_path = tmp_dir.join(format!("thumb-{}.webp", payload.media_id));
    let tmp_paths = [in_path.clone(), out_path.clone(), thumb_path.clone()];
    let _tmp_guard = TmpCleanupGuard(tmp_paths.to_vec());

    let kind = payload.kind.as_deref().unwrap_or("video");
    tracing::info!(
        media_id = %payload.media_id,
        kind = %kind,
        source_key = %payload.source_key,
        dest_key = %payload.dest_key,
        "starting heavy media job"
    );

    match kind {
        "file" => handle_heavy_file(&ctx, &payload, callback_url, &in_path, &tmp_paths).await,
        "video" => {
            handle_video(
                &ctx,
                &payload,
                callback_url,
                &in_path,
                &out_path,
                &thumb_path,
                &tmp_paths,
            )
            .await
        }
        other => {
            tracing::warn!(media_id = %payload.media_id, kind = %other, "unsupported heavy media kind");
            Err(anyhow::anyhow!("unsupported heavy media kind: {other}").into())
        }
    }
}

#[tokio::main]
async fn main() -> Result<(), LambdaError> {
    tracing_subscriber::fmt()
        .with_env_filter(EnvFilter::from_default_env())
        .json()
        .without_time()
        .init();

    let account_id = std::env::var("R2_ACCOUNT_ID").expect("R2_ACCOUNT_ID must be set");
    let access_key = std::env::var("R2_ACCESS_KEY_ID").expect("R2_ACCESS_KEY_ID must be set");
    let secret_key =
        std::env::var("R2_SECRET_ACCESS_KEY").expect("R2_SECRET_ACCESS_KEY must be set");
    let bucket = std::env::var("R2_BUCKET_NAME").unwrap_or_else(|_| "codexter-media".to_string());
    let webhook_url = std::env::var("LAMBDA_WEBHOOK_URL")
        .ok()
        .filter(|s| !s.trim().is_empty());
    let webhook_secret =
        std::env::var("LAMBDA_WEBHOOK_SECRET").expect("LAMBDA_WEBHOOK_SECRET must be set");
    assert!(
        !webhook_secret.trim().is_empty(),
        "LAMBDA_WEBHOOK_SECRET must not be empty"
    );

    let http = reqwest::Client::builder()
        .timeout(Duration::from_secs(15))
        .build()?;
    let ctx = Arc::new(AppContext {
        s3: build_r2_client(&account_id, &access_key, &secret_key),
        bucket,
        http,
        webhook_url,
        webhook_secret,
    });

    run(service_fn(move |event| {
        let ctx = ctx.clone();
        async move { function_handler(ctx, event).await }
    }))
    .await
}
