use super::{Result, error};
use image::{
    DynamicImage, ImageDecoder, ImageFormat as Format, ImageReader,
    codecs::{
        ico::{IcoEncoder, IcoFrame},
        jpeg::JpegEncoder,
    },
    imageops::FilterType,
};
use std::{io::Cursor, path::Path};

#[derive(Default, serde::Deserialize)]
pub struct Options {
    format: String,
    quality: u8,
    width: Option<u32>,
    height: Option<u32>,
    crop: Option<[f64; 4]>,
    ratio: Option<[u16; 2]>,
    rotation: u16,
    horizontal: bool,
    vertical: bool,
    grayscale: bool,
}

fn check(w: u32, h: u32) -> Result<()> {
    if w == 0 || h == 0 || w.max(h) > 65535 || u64::from(w) * u64::from(h) > 50_000_000 {
        return Err("Use dimensions between 1 and 65,535 px and at most 50 megapixels.".into());
    }
    Ok(())
}

pub fn load(path: &Path, paste: Option<&[u8]>) -> Result<DynamicImage> {
    match paste {
        Some(data) => decode(ImageReader::new(Cursor::new(data))),
        None => decode(ImageReader::open(path).map_err(error)?),
    }
}

fn decode<R: std::io::BufRead + std::io::Seek>(reader: ImageReader<R>) -> Result<DynamicImage> {
    let mut decoder = reader
        .with_guessed_format()
        .map_err(error)?
        .into_decoder()
        .map_err(error)?;
    let (w, h) = decoder.dimensions();
    check(w, h)?;
    let orientation = decoder.orientation().map_err(error)?;
    let mut image = DynamicImage::from_decoder(decoder).map_err(error)?;
    image.apply_orientation(orientation);
    Ok(image)
}

impl Options {
    pub fn extension(&self) -> Result<&str> {
        match self.format.as_str() {
            "jpg" | "png" | "webp" | "gif" | "bmp" | "tga" | "tiff" | "ico" => Ok(&self.format),
            _ => Err("Unknown image format.".into()),
        }
    }

    fn transform(&self, mut img: DynamicImage) -> Result<DynamicImage> {
        if let Some(rect) = self.crop {
            if !rect.iter().all(|v| (0.0..=1.0).contains(v)) {
                return Err("Invalid crop.".into());
            }
            let [x, y, right, bottom] = std::array::from_fn(|i| {
                (rect[i]
                    * f64::from(if i % 2 == 0 {
                        img.width()
                    } else {
                        img.height()
                    }))
                .round() as u32
            });
            if right <= x || bottom <= y {
                return Err("Select a larger crop.".into());
            }
            img = img.crop_imm(x, y, right - x, bottom - y);
        }
        if let Some([a, b]) = self.ratio {
            if a == 0 || b == 0 {
                return Err("Invalid aspect ratio.".into());
            }
            let ratio = f64::from(a) / f64::from(b);
            let (w, h) = (img.width(), img.height());
            let cw = w.min((f64::from(h) * ratio).round() as u32).max(1);
            let ch = h.min((f64::from(w) / ratio).round() as u32).max(1);
            if (cw, ch) != (w, h) {
                img = img.crop_imm((w - cw) / 2, (h - ch) / 2, cw, ch);
            }
        }
        use image::metadata::Orientation;
        img.apply_orientation(match self.rotation {
            0 => Orientation::NoTransforms,
            90 => Orientation::Rotate90,
            180 => Orientation::Rotate180,
            270 => Orientation::Rotate270,
            _ => return Err("Invalid rotation.".into()),
        });
        if self.horizontal {
            img.apply_orientation(Orientation::FlipHorizontal);
        }
        if self.vertical {
            img.apply_orientation(Orientation::FlipVertical);
        }
        let (w, h) = (img.width(), img.height());
        let scale = |size: u32, from: u32, to: u32| {
            (f64::from(size) * f64::from(to) / f64::from(from))
                .round()
                .max(1.0) as u32
        };
        let (mut width, mut height) = match (self.width, self.height) {
            (Some(a), Some(b)) => (a, b),
            (Some(a), None) => (a, scale(h, w, a)),
            (None, Some(b)) => (scale(w, h, b), b),
            _ => (w, h),
        };
        check(width, height)?;
        if self.format == "ico" && width.max(height) > 256 {
            let side = width.max(height);
            (width, height) = (scale(width, side, 256), scale(height, side, 256));
        }
        if (w, h) != (width, height) {
            // The resize filter allocates a source-width by output-height float buffer.
            check(w, height)?;
            img = img.resize_exact(width, height, FilterType::Lanczos3);
        }
        if self.grayscale {
            img = img.grayscale();
        }
        if matches!(self.format.as_str(), "jpg" | "bmp") && img.color().has_alpha() {
            let mut white = image::RgbImage::from_pixel(width, height, image::Rgb([255; 3]));
            for (dst, src) in white.pixels_mut().zip(img.into_rgba8().pixels()) {
                let alpha = u32::from(src[3]);
                for i in 0..3 {
                    dst[i] = ((u32::from(src[i]) * alpha + 255 * (255 - alpha) + 127) / 255) as u8;
                }
            }
            img = DynamicImage::ImageRgb8(white);
        }
        Ok(img)
    }

    pub fn encode(&self, img: DynamicImage) -> Result<Vec<u8>> {
        let format = Format::from_extension(self.extension()?).ok_or("Unsupported output.")?;
        let img = self.transform(img)?;
        let mut output = Cursor::new(Vec::new());
        match format {
            Format::Jpeg => JpegEncoder::new_with_quality(&mut output, self.quality.clamp(1, 100))
                .encode_image(&DynamicImage::ImageRgb8(img.into_rgb8()))
                .map_err(error)?,
            Format::Ico => {
                let side = img.width().max(img.height());
                let mut frames = Vec::new();
                for size in [16, 32, 48, 64, 128, 256]
                    .into_iter()
                    .filter(|s| *s < side)
                    .chain([side])
                {
                    let scaled = img.resize(size, size, FilterType::Lanczos3).into_rgba8();
                    frames.push(
                        IcoFrame::as_png(
                            &scaled,
                            scaled.width(),
                            scaled.height(),
                            image::ExtendedColorType::Rgba8,
                        )
                        .map_err(error)?,
                    );
                }
                IcoEncoder::new(&mut output)
                    .encode_images(&frames)
                    .map_err(error)?;
            }
            _ => DynamicImage::ImageRgba8(img.into_rgba8())
                .write_to(&mut output, format)
                .map_err(error)?,
        }
        Ok(output.into_inner())
    }
}

pub fn preview(img: DynamicImage, options: Option<Options>, copy: bool) -> Result<Vec<u8>> {
    let (img, size) = match options {
        Some(o) if copy => (o.transform(img)?, 0),
        Some(o) => {
            let format = Format::from_extension(o.extension()?).ok_or("Unsupported output.")?;
            let data = o.encode(img)?;
            (
                image::load_from_memory_with_format(&data, format).map_err(error)?,
                data.len() as u32,
            )
        }
        None => (img, 0),
    };
    let mut out = Cursor::new(Vec::new());
    if !copy {
        for v in [img.width(), img.height(), size] {
            out.get_mut().extend(v.to_le_bytes());
        }
        out.set_position(12);
    }
    let img = if !copy && img.width().max(img.height()) > 1080 {
        img.thumbnail(1080, 1080)
    } else {
        img
    };
    img.write_to(&mut out, Format::Png).map_err(error)?;
    Ok(out.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn fits_ratio_before_rotation_and_resize() {
        let options = Options {
            ratio: Some([4, 3]),
            rotation: 90,
            width: Some(60),
            grayscale: true,
            ..Default::default()
        };
        for (w, h) in [(160, 90), (80, 120)] {
            let img = options.transform(DynamicImage::new_rgb8(w, h)).unwrap();
            assert_eq!((img.width(), img.height()), (60, 80));
            assert_eq!(img.color(), image::ColorType::L8);
        }
    }

    #[test]
    fn rejects_extreme_resize_intermediate() {
        let options = Options {
            format: "png".into(),
            quality: 90,
            width: Some(1),
            height: Some(60000),
            ..Default::default()
        };
        assert!(
            options
                .transform(DynamicImage::new_rgba8(60000, 1))
                .is_err()
        );
    }

    #[test]
    fn crop_resize_and_decode_all_formats() {
        for ext in ["jpg", "png", "webp", "bmp", "tiff", "tga", "ico", "gif"] {
            let o = Options {
                format: ext.into(),
                quality: 85,
                width: Some(40),
                height: None,
                crop: Some([0.25, 0., 0.75, 1.]),
                ..Default::default()
            };
            let data = preview(DynamicImage::new_rgba8(16, 6), Some(o), false).unwrap();
            let img = image::load_from_memory(&data[12..]).unwrap();
            assert_eq!((img.width(), img.height()), (40, 30), "{ext}");
        }
    }
}
