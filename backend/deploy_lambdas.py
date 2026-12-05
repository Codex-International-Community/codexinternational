#!/usr/bin/env python3
"""Deploy compiled ARM64 Lambda bootstrap binaries to AWS Lambda using boto3."""

import argparse
import io
import os
import sys
import zipfile
from pathlib import Path

import boto3

ROOT = Path(__file__).resolve().parent.parent
BACKEND = Path(__file__).resolve().parent


def load_dotenv(path: Path) -> None:
    if not path.exists():
        return
    for raw in path.read_text(encoding="utf-8").splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def zip_bootstrap(bootstrap_path: Path) -> bytes:
    if not bootstrap_path.is_file():
        raise FileNotFoundError(f"bootstrap not found: {bootstrap_path}")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        info = zipfile.ZipInfo("bootstrap")
        info.external_attr = 0o100755 << 16  # executable bit required for provided.al2023
        zf.writestr(info, bootstrap_path.read_bytes())
    return buf.getvalue()


def deploy_one(client, fn_name: str, bootstrap_path: Path) -> None:
    payload = zip_bootstrap(bootstrap_path)
    print(f"Uploading {fn_name} ({len(payload) / (1024 * 1024):.2f} MB)...")
    resp = client.update_function_code(FunctionName=fn_name, ZipFile=payload)
    client.get_waiter("function_updated_v2").wait(FunctionName=fn_name)
    print(f"OK {fn_name}: rev={resp.get('RevisionId')} modified={resp.get('LastModified')}")


def main() -> int:
    parser = argparse.ArgumentParser(description="Deploy Codexter Lambda binaries")
    parser.add_argument("--only", choices=["light", "heavy"], help="Deploy single lambda")
    args = parser.parse_args()

    load_dotenv(ROOT / ".env")
    load_dotenv(BACKEND / ".env")

    region = os.environ.get("AWS_REGION") or os.environ.get("AWS_DEFAULT_REGION") or "ap-southeast-1"
    light_fn = os.environ.get("AWS_LAMBDA_LIGHT_FN") or "codexter-light-media-compressor"
    heavy_fn = (
        os.environ.get("AWS_LAMBDA_HEAVY_FN")
        or os.environ.get("AWS_LAMBDA_VIDEO_FN")
        or "codexter-video-compressor"
    )

    targets = {
        "light": (
            light_fn,
            BACKEND / "lambda-light-media-compressor/target/lambda/lambda-light-media-compressor/bootstrap",
        ),
        "heavy": (
            heavy_fn,
            BACKEND / "lambda-heavy-media-compressor/target/lambda/lambda-heavy-media-compressor/bootstrap",
        ),
    }

    client = boto3.client("lambda", region_name=region)
    keys = [args.only] if args.only else ["light", "heavy"]
    for key in keys:
        fn_name, path = targets[key]
        deploy_one(client, fn_name, path)
    return 0


if __name__ == "__main__":
    sys.exit(main())
