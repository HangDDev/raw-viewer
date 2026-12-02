//! Diagnostic tool: shows which previews a container really embeds.
//!
//! ```text
//! cargo run --example probe -- path/to/photo.NEF
//! ```

use std::path::Path;
use std::time::Instant;

use raw_viewer_lib::preview::{self, Tier};
use raw_viewer_lib::xmp;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let argument = std::env::args().nth(1).ok_or("usage: probe <image path>")?;
    let path = Path::new(&argument);

    println!("file: {}", path.display());

    match xmp::find_sidecar(path) {
        Some(sidecar) => {
            let meta = xmp::read_rating_label(path);
            println!(
                "  sidecar: {} (rating={}, label={:?})",
                sidecar.display(),
                meta.rating,
                meta.label
            );
        }
        None => println!("  sidecar: none"),
    }

    for (width, height, bytes) in preview::describe_previews(path)? {
        println!("  candidate {width}x{height} ({} KB)", bytes / 1024);
    }

    for tier in [Tier::Fast, Tier::Full] {
        let started = Instant::now();
        let payload = preview::extract_embedded_preview(path, tier)?;
        let (width, height) = preview::jpeg::dimensions(&payload.jpeg).unwrap_or((0, 0));

        println!(
            "  {tier:?}: {width}x{height} ({} KB) generated={} orientation={} full={:?} in {:?}",
            payload.jpeg.len() / 1024,
            payload.generated,
            payload.orientation,
            payload.full_size,
            started.elapsed()
        );
    }

    Ok(())
}
