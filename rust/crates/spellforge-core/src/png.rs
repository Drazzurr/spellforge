//! PNG encoding from RGBA pixels (native desktop export; the browser uses its own canvas).

/// Options for [`encode_rgba`].
#[derive(Debug, Clone, Copy, Default)]
pub struct PngOptions {
    /// Pixels per inch to record (e.g. 300 for print); None writes no pHYs chunk.
    pub dpi: Option<u32>,
    /// Smaller files, slower: `true` uses the best compression.
    pub best: bool,
}

/// Encodes 8-bit RGBA pixels (width * height * 4 bytes, rows top to bottom) as a PNG file.
pub fn encode_rgba(width: u32, height: u32, rgba: &[u8], o: PngOptions) -> Result<Vec<u8>, String> {
    let need = width as usize * height as usize * 4;
    if width == 0 || height == 0 || rgba.len() != need {
        return Err(format!("expected {need} bytes of RGBA for {width}x{height}, got {}", rgba.len()));
    }
    let mut out = Vec::new();
    {
        let mut enc = png::Encoder::new(&mut out, width, height);
        enc.set_color(png::ColorType::Rgba);
        enc.set_depth(png::BitDepth::Eight);
        enc.set_compression(if o.best { png::Compression::Best } else { png::Compression::Default });
        if let Some(dpi) = o.dpi {
            let ppm = (dpi as f64 / 0.0254).round() as u32;
            enc.set_pixel_dims(Some(png::PixelDimensions { xppu: ppm, yppu: ppm, unit: png::Unit::Meter }));
        }
        let mut w = enc.write_header().map_err(|e| e.to_string())?;
        w.write_image_data(rgba).map_err(|e| e.to_string())?;
        w.finish().map_err(|e| e.to_string())?;
    }
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_and_decodes() {
        let px: Vec<u8> = (0..2 * 3 * 4).map(|i| (i * 10) as u8).collect();
        let bytes = encode_rgba(2, 3, &px, PngOptions { dpi: Some(300), best: false }).unwrap();
        assert_eq!(&bytes[..8], b"\x89PNG\r\n\x1a\n");
        let dec = png::Decoder::new(std::io::Cursor::new(&bytes));
        let mut r = dec.read_info().unwrap();
        let mut buf = vec![0; r.output_buffer_size()];
        let info = r.next_frame(&mut buf).unwrap();
        assert_eq!((info.width, info.height), (2, 3));
        assert_eq!(&buf[..info.buffer_size()], &px[..]);
        assert_eq!(r.info().pixel_dims.unwrap().xppu, 11811);
        assert!(encode_rgba(2, 2, &px, PngOptions::default()).is_err());
    }
}
