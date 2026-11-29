#!/bin/bash
# ==============================================================================
# Script Build Binary Linux via Docker (Dengan Persistent Cache)
# Output file: target/release/backend (Linux x86_64 ELF)
# ==============================================================================

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
BLUE='\033[0;34m'
NC='\033[0m'

echo -e "${YELLOW}[INFO] Starting Build Codexter Backend for Linux via Docker (Cached)...${NC}"

if ! command -v docker >/dev/null 2>&1; then
    echo -e "${RED}[ERROR] Docker not detected. Make sure Docker Desktop is active.${NC}"
    exit 1
fi

PROJECT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$PROJECT_DIR"

echo -e "${BLUE}[INFO] Directory: $PROJECT_DIR${NC}"
echo -e "${BLUE}[INFO] Using persistent cache (codexter-cargo-registry, codexter-cargo-git)...${NC}"

# Matikan path conversion di Git Bash Windows
export MSYS_NO_PATHCONV=1

# Jalankan build dengan Docker Named Volumes untuk cache crates.io
docker run --rm \
    -v "$PROJECT_DIR":/app \
    -w /app \
    -v codexter-cargo-registry:/usr/local/cargo/registry \
    -v codexter-cargo-git:/usr/local/cargo/git \
    rust:1.99.1 \
    cargo build --release --bin backend

echo -e "\n${GREEN}[SUCCESS] Build for Linux completed!${NC}"
echo -e "${GREEN}[OUTPUT] File binary Linux: target/release/backend${NC}"

if [ -f "target/release/backend" ]; then
    ls -lh "target/release/backend"
    if command -v file >/dev/null 2>&1; then
        file "target/release/backend"
    fi
fi
