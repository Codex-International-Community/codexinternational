use std::fs::File;
use std::io::{Cursor, Read, Seek};
use std::path::Path;

use anyhow::{Result, bail};

const ZIP_MAX_TOTAL_BYTES: u64 = 2 * 1024 * 1024 * 1024; // 2 GB uncompressed cap for heavy files
const ZIP_MAX_ENTRIES: usize = 5_000;
const ZIP_MAX_RATIO_GENERAL: f64 = 25.0;
const ZIP_MAX_RATIO_OFFICE: f64 = 100.0;
const ZIP_SMALL_RATIO_BYPASS_BYTES: u64 = 10 * 1024 * 1024;
const ZIP_MAX_NESTED_DEPTH: usize = 1;

/// Streaming decompression-bomb guard for large `.zip` and OpenXML Office archives in `/tmp`.
pub struct ZipBombGuard;

impl ZipBombGuard {
    pub fn inspect_zip_file(path: &Path, is_office: bool) -> Result<()> {
        let compressed_total = std::fs::metadata(path)?.len().max(1);
        let file = File::open(path)?;
        Self::inspect_reader(file, compressed_total, is_office, 0)
    }

    fn inspect_reader<R: Read + Seek>(
        reader: R,
        compressed_total: u64,
        is_office: bool,
        depth: usize,
    ) -> Result<()> {
        if depth > ZIP_MAX_NESTED_DEPTH {
            bail!("SECURITY_REJECTED: decompression bomb detected");
        }

        let mut archive = zip::ZipArchive::new(reader)
            .map_err(|_| anyhow::anyhow!("SECURITY_REJECTED: invalid or corrupted zip archive"))?;

        if archive.len() > ZIP_MAX_ENTRIES {
            bail!("SECURITY_REJECTED: decompression bomb detected");
        }

        let mut total_actual: u64 = 0;
        let max_ratio = if is_office {
            ZIP_MAX_RATIO_OFFICE
        } else {
            ZIP_MAX_RATIO_GENERAL
        };
        let mut buf = [0u8; 8192];

        for idx in 0..archive.len() {
            let mut entry = archive
                .by_index(idx)
                .map_err(|_| anyhow::anyhow!("SECURITY_REJECTED: decompression bomb detected"))?;

            if entry.is_dir() {
                continue;
            }

            let entry_name = entry
                .name()
                .map_err(|_| {
                    anyhow::anyhow!("SECURITY_REJECTED: invalid or corrupted zip archive")
                })?
                .to_ascii_lowercase();
            let is_nested_archive = entry_name.ends_with(".zip")
                || entry_name.ends_with(".gz")
                || entry_name.ends_with(".tar")
                || entry_name.ends_with(".7z")
                || entry_name.ends_with(".rar");

            let remaining_budget = ZIP_MAX_TOTAL_BYTES.saturating_sub(total_actual);
            let mut limited = (&mut entry).take(remaining_budget + 1);
            let mut entry_bytes = Vec::new();

            loop {
                let n = limited.read(&mut buf).map_err(|_| {
                    anyhow::anyhow!("SECURITY_REJECTED: decompression bomb detected")
                })?;
                if n == 0 {
                    break;
                }
                total_actual = total_actual.saturating_add(n as u64);
                if total_actual > ZIP_MAX_TOTAL_BYTES {
                    bail!("SECURITY_REJECTED: decompression bomb detected");
                }
                if is_nested_archive {
                    if entry_bytes.len().saturating_add(n) > 64 * 1024 * 1024 {
                        bail!("SECURITY_REJECTED: nested archive exceeds inspection limit");
                    }
                    entry_bytes.extend_from_slice(&buf[..n]);
                }
            }

            if is_nested_archive {
                if depth + 1 > ZIP_MAX_NESTED_DEPTH {
                    bail!("SECURITY_REJECTED: decompression bomb detected");
                }
                if entry_name.ends_with(".zip") {
                    let nested_len = (entry_bytes.len() as u64).max(1);
                    Self::inspect_reader(Cursor::new(entry_bytes), nested_len, false, depth + 1)?;
                } else {
                    bail!("SECURITY_REJECTED: decompression bomb detected");
                }
            }
        }

        if total_actual >= ZIP_SMALL_RATIO_BYPASS_BYTES {
            let ratio = (total_actual as f64) / (compressed_total as f64);
            if ratio > max_ratio {
                bail!("SECURITY_REJECTED: decompression bomb detected");
            }
        }

        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Write;
    use zip::{ZipWriter, write::SimpleFileOptions};

    fn build_zip_bytes(entries: &[(&str, &[u8])]) -> Vec<u8> {
        let mut buf = Cursor::new(Vec::new());
        {
            let mut writer = ZipWriter::new(&mut buf);
            for (name, data) in entries {
                writer
                    .start_file(*name, SimpleFileOptions::default())
                    .expect("start file");
                writer.write_all(data).expect("write data");
            }
            writer.finish().expect("finish zip");
        }
        buf.into_inner()
    }

    #[test]
    fn allows_valid_zip_file_and_rejects_deeply_nested_zip() {
        let dir = std::env::temp_dir();
        let valid_path = dir.join("heavy_zip_guard_valid.zip");
        let nested_path = dir.join("heavy_zip_guard_nested.zip");

        let valid = build_zip_bytes(&[("notes.txt", b"hello codexinternational")]);
        std::fs::write(&valid_path, &valid).unwrap();
        assert!(ZipBombGuard::inspect_zip_file(&valid_path, false).is_ok());
        let _ = std::fs::remove_file(&valid_path);

        let inner = build_zip_bytes(&[("payload.txt", b"nested")]);
        let outer = build_zip_bytes(&[("inner.zip", &inner)]);
        let nested = build_zip_bytes(&[("outer.zip", &outer)]);
        std::fs::write(&nested_path, &nested).unwrap();
        assert!(ZipBombGuard::inspect_zip_file(&nested_path, false).is_err());
        let _ = std::fs::remove_file(&nested_path);
    }
}
