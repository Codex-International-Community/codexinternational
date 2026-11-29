# CODEXINTERNATIONAL (CODEXTER)

Platform komunitas IT berbasis Rust Axum + PostgreSQL + Valkey 9.x + Cloudflare R2 + AWS Lambda dengan client web React TypeScript dan roadmap mobile Kotlin (transisi via Capacitor Hybrid).

> **Positioning:** *"Seakrab WhatsApp, serapi Discord — tempat nongkrong dan tanya-jawab komunitas IT tanpa pertanyaan yang tenggelam, kode rapi (Markdown & Code Block), dan kontribusi tercatat."*

## Arah Produk & Keunggulan Utama

- **Komposisi 3 Lapisan (Tanpa Memangkas Fitur):**
  1. **Pintu Masuk Akrab:** Chat komunitas dengan template channel awal sederhana (`#ngobrol`, `#tanya-jawab`, `#showcase`, `#info-komunitas`, dapat ditambah kapan saja) + Stories 24 jam.
  2. **Kapabilitas & Moat Komunitas IT (`backend/src/moat/`):** *Solved-to-Wiki* (ubah diskusi menjadi artikel Q&A publik untuk SEO), *Verified Builder Profile* (+ badge SVG GitHub), *Runnable Code Snippets & Diff*, *Skill Radar & Question Routing*, serta *Channel ↔ Threads Bridge*.
  3. **AI Native (`backend/src/ai/`):** *Catch Me Up*, *Smart Semantic Search*, *Auto-Triage Moderasi*, *Slash Command AI*, dan *Voice Meeting Notes* berbasis DeepSeek v4.1 Flash multi-key pool.
- **Onboarding Invite-First:** Gratis (`ACTIVE`) untuk member awal yang bergabung melalui *invite link* berbatas waktu atau *invite personal* admin komunitas; *Entry Gate* berbayar berlaku untuk pendaftaran publik di luar jalur *invite* dan pencegahan *ban evasion*.
- **Ekosistem Bot Self-Hosted (BYOB):** Developer/admin komunitas menjalankan server bot sendiri menggunakan `bot_tokens` terotorisasi (`APPROVED` oleh `dev`); *Managed Bot Hosting* ditunda ke fase lanjutan.
- **Ekspansi Lintas Bidang:** Berakar di komunitas IT, dengan dukungan format tambahan (seperti LaTeX dan 3D) serta penyesuaian identitas netral mengikuti *demand* nyata.

## Navigasi Dokumentasi

- [`INDEX.md`](INDEX.md) — Peta navigasi arsitektur & aturan prioritas dokumen.
- [`backend/PRD.md`](backend/PRD.md) — Spesifikasi arsitektur, state schema, DDL, invariants (`INV-1..16`), dan decision log.
- [`backend/TASKS.md`](backend/TASKS.md) — Roadmap implementasi TDD per fase.
- [`backend/README.md`](backend/README.md) — Catatan setup lokal, perintah cargo, dan pipeline media.

## Pipeline Media & Keamanan Upload

Semua media melewati satu jalur kompresi seragam (tanpa folder `original/` atau bypass) dengan dua profil `quality_tier`:

- **Video (`video/mp4`, `video/webm`, `video/quicktime`):**
  - `standard`: maks `1080p`, CRF `26–28`, `-maxrate 2.5M`, AAC `128 kbps`, ukuran maks `50 MB`, **durasi maks 3 menit (`180s`)**.
  - `pro`: maks `2160p` (4K), CRF `20–22`, `-maxrate 8M`, AAC `192–256 kbps`, ukuran maks `200 MB`, **durasi maks 5 menit (`300s`)**.
- **Gambar:** `standard` maks `1920px` (`5 MB`), `pro` maks `3840px` (`10 MB`).
- **Pertahanan Decompression Bomb:** Pre-flight `ffprobe` + hard limits FFmpeg (`Video Bomb`), `ImageReader` `Limits` (`Image Bomb`), dan streaming `ZipBombGuard` untuk `.zip`/Office (`.docx`, `.xlsx`, `.pptx`).
