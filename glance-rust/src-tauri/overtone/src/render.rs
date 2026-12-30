//! Direct3D 11 + DirectComposition. The GPU does the drawing, text is rasterised only when it changes.
use crate::audio::BANDS;
use windows::Win32::Foundation::{CloseHandle, HANDLE, HMODULE, HWND};
use windows::Win32::Graphics::Direct2D::Common::*;
use windows::Win32::Graphics::Direct2D::*;
use windows::Win32::Graphics::Direct3D::Fxc::D3DCompile;
use windows::Win32::Graphics::Direct3D::*;
use windows::Win32::Graphics::Direct3D11::*;
use windows::Win32::Graphics::DirectComposition::*;
use windows::Win32::Graphics::DirectWrite::*;
use windows::Win32::Graphics::Dxgi::Common::*;
use windows::Win32::Graphics::Dxgi::*;
use windows::Win32::Graphics::Gdi::*;
use windows::Win32::System::Threading::WaitForSingleObject;
use windows::core::{Interface, PCSTR, Result, s, w};
use windows_numerics::Vector2;

/// Cover, title, artist, previous title, previous artist, then four lyric slots.
pub const IMAGES: usize = 9;

/// Must match `cbuffer Frame` in overlay.hlsl.
#[repr(C)]
#[derive(Clone, Copy, Default)]
pub struct Frame {
    pub size: [f32; 2],
    pub time: f32,
    pub open: f32,
    pub drop: f32,
    pub kick: f32,
    pub snare: f32,
    pub fade: f32,
    pub color: [[f32; 4]; 3],
    pub old_color: [[f32; 4]; 3],
    pub rect: [[f32; 4]; IMAGES],
    pub look: [[f32; 4]; IMAGES],
    pub bands: [[f32; 4]; BANDS / 4],
    /// In bar heights, for the darker backdrop behind text.
    pub lyric_half: f32,
    pub lyric_dark: f32,
    pub title_end: f32,
    pub title_dark: f32,
    /// Where the spectrum starts, in bar heights.
    pub spectrum_from: f32,
    /// Position of the song-change wave, in bar heights.
    pub crest: f32,
    /// 1 during a song change.
    pub changing: f32,
    /// How much of the wave shows behind the lyrics, and how solid the background is.
    pub behind: f32,
    pub glass: f32,
    pub pad: [f32; 3],
}

#[derive(Clone)]
pub struct Image {
    view: ID3D11ShaderResourceView,
    pub w: f32,
    pub h: f32,
}

pub struct Renderer {
    device: ID3D11Device,
    ctx: ID3D11DeviceContext,
    swap: IDXGISwapChain2,
    /// Signals when the display is ready for another frame.
    ready: HANDLE,
    target: ID3D11RenderTargetView,
    constants: ID3D11Buffer,
    d2d: ID2D1DeviceContext,
    dwrite: IDWriteFactory,
    interval: u32,
    _composition: (IDCompositionDevice, IDCompositionTarget, IDCompositionVisual),
}

impl Renderer {
    pub fn new(hwnd: HWND, w: u32, h: u32) -> Result<Self> {
        unsafe {
            let (mut device, mut ctx) = (None, None);
            // The low-power GPU is plenty for one thin strip. Its driver also needs a third of the memory
            // of a gaming card, and the gaming card stays free.
            let adapter: Option<IDXGIAdapter> = CreateDXGIFactory1::<IDXGIFactory6>()
                .and_then(|f| f.EnumAdapterByGpuPreference(0, DXGI_GPU_PREFERENCE_MINIMUM_POWER))
                .ok();
            D3D11CreateDevice(
                adapter.as_ref(),
                if adapter.is_some() {
                    D3D_DRIVER_TYPE_UNKNOWN
                } else {
                    D3D_DRIVER_TYPE_HARDWARE
                },
                HMODULE::default(),
                D3D11_CREATE_DEVICE_BGRA_SUPPORT | D3D11_CREATE_DEVICE_SINGLETHREADED,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                Some(&mut ctx),
            )?;
            let (device, ctx) = (device.unwrap(), ctx.unwrap());
            let dxgi: IDXGIDevice = device.cast()?;
            let factory: IDXGIFactory2 = dxgi.GetAdapter()?.GetParent()?;
            let swap = factory.CreateSwapChainForComposition(
                &device,
                &DXGI_SWAP_CHAIN_DESC1 {
                    Width: w,
                    Height: h,
                    Format: DXGI_FORMAT_B8G8R8A8_UNORM,
                    SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
                    BufferUsage: DXGI_USAGE_RENDER_TARGET_OUTPUT,
                    BufferCount: 2,
                    SwapEffect: DXGI_SWAP_EFFECT_FLIP_SEQUENTIAL,
                    AlphaMode: DXGI_ALPHA_MODE_PREMULTIPLIED,
                    Flags: DXGI_SWAP_CHAIN_FLAG_FRAME_LATENCY_WAITABLE_OBJECT.0 as u32,
                    ..Default::default()
                },
                None,
            )?;
            let swap: IDXGISwapChain2 = swap.cast()?;
            swap.SetMaximumFrameLatency(1)?;
            let mut target = None;
            device.CreateRenderTargetView(&swap.GetBuffer::<ID3D11Texture2D>(0)?, None, Some(&mut target))?;

            let composition: IDCompositionDevice = DCompositionCreateDevice(&dxgi)?;
            let root = composition.CreateTargetForHwnd(hwnd, true)?;
            let visual = composition.CreateVisual()?;
            visual.SetContent(&swap)?;
            root.SetRoot(&visual)?;
            composition.Commit()?;

            let (vs, ps) = (compile(s!("vs"), s!("vs_5_0"))?, compile(s!("ps"), s!("ps_5_0"))?);
            let (mut vertex, mut pixel, mut constants, mut sampler) = (None, None, None, None);
            device.CreateVertexShader(&vs, None, Some(&mut vertex))?;
            device.CreatePixelShader(&ps, None, Some(&mut pixel))?;
            device.CreateBuffer(
                &D3D11_BUFFER_DESC {
                    ByteWidth: size_of::<Frame>() as u32,
                    BindFlags: D3D11_BIND_CONSTANT_BUFFER.0 as u32,
                    ..Default::default()
                },
                None,
                Some(&mut constants),
            )?;
            device.CreateSamplerState(
                &D3D11_SAMPLER_DESC {
                    Filter: D3D11_FILTER_MIN_MAG_MIP_LINEAR,
                    AddressU: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressV: D3D11_TEXTURE_ADDRESS_CLAMP,
                    AddressW: D3D11_TEXTURE_ADDRESS_CLAMP,
                    ..Default::default()
                },
                Some(&mut sampler),
            )?;
            ctx.IASetPrimitiveTopology(D3D_PRIMITIVE_TOPOLOGY_TRIANGLELIST);
            ctx.VSSetShader(&vertex.unwrap(), None);
            ctx.PSSetShader(&pixel.unwrap(), None);
            ctx.PSSetSamplers(0, Some(&[sampler]));
            ctx.PSSetConstantBuffers(0, Some(&[constants.clone()]));
            ctx.RSSetViewports(Some(&[D3D11_VIEWPORT {
                Width: w as f32,
                Height: h as f32,
                MaxDepth: 1.0,
                ..Default::default()
            }]));

            let d2d = D2D1CreateDevice(&dxgi, None)?.CreateDeviceContext(D2D1_DEVICE_CONTEXT_OPTIONS_NONE)?;
            d2d.SetTextAntialiasMode(D2D1_TEXT_ANTIALIAS_MODE_GRAYSCALE);

            // Draw at 60 to 75 fps. A 144 Hz screen shows every second refresh.
            let mut mode = DEVMODEW {
                dmSize: size_of::<DEVMODEW>() as u16,
                ..Default::default()
            };
            _ = EnumDisplaySettingsW(None, ENUM_CURRENT_SETTINGS, &mut mode);

            Ok(Self {
                device,
                ctx,
                ready: swap.GetFrameLatencyWaitableObject(),
                swap,
                target: target.unwrap(),
                constants: constants.unwrap(),
                d2d,
                dwrite: DWriteCreateFactory(DWRITE_FACTORY_TYPE_SHARED)?,
                interval: ((mode.dmDisplayFrequency as f32 / 60.0).round() as u32).clamp(1, 4),
                _composition: (composition, root, visual),
            })
        }
    }

    /// Waits for the display.
    pub fn draw(&self, frame: &Frame, images: [Option<&Image>; IMAGES]) -> Result<()> {
        unsafe {
            // Sleeping here is far cheaper than letting Present block inside the graphics driver.
            WaitForSingleObject(self.ready, 100);
            self.ctx
                .UpdateSubresource(&self.constants, 0, None, (&raw const *frame).cast(), 0, 0);
            self.ctx
                .PSSetShaderResources(0, Some(&images.map(|i| i.map(|i| i.view.clone()))));
            self.ctx.ClearRenderTargetView(&self.target, &[0.0; 4]);
            self.ctx.OMSetRenderTargets(Some(&[Some(self.target.clone())]), None);
            self.ctx.Draw(3, 0);
            self.swap.Present(self.interval, DXGI_PRESENT(0)).ok()
        }
    }

    pub fn image(&self, bgra: &[u8], side: u32) -> Result<Image> {
        let data = D3D11_SUBRESOURCE_DATA {
            pSysMem: bgra.as_ptr().cast(),
            SysMemPitch: side * 4,
            SysMemSlicePitch: 0,
        };
        Ok(self.texture(side, side, Some(&data))?.1)
    }

    /// White text on transparent. Shrinks text that is too wide, then cuts it with an ellipsis.
    pub fn text(&self, text: &str, px: f32, weight: i32, max_w: f32) -> Result<Image> {
        unsafe {
            let utf16: Vec<u16> = text.encode_utf16().collect();
            let layout = |px: f32| -> Result<(IDWriteTextLayout, DWRITE_TEXT_METRICS)> {
                let format = self.dwrite.CreateTextFormat(
                    w!("Segoe UI Variable Display"),
                    None,
                    DWRITE_FONT_WEIGHT(weight),
                    DWRITE_FONT_STYLE_NORMAL,
                    DWRITE_FONT_STRETCH_NORMAL,
                    px,
                    w!(""),
                )?;
                format.SetWordWrapping(DWRITE_WORD_WRAPPING_NO_WRAP)?;
                let trimming = DWRITE_TRIMMING {
                    granularity: DWRITE_TRIMMING_GRANULARITY_CHARACTER,
                    ..Default::default()
                };
                format.SetTrimming(&trimming, &self.dwrite.CreateEllipsisTrimmingSign(&format)?)?;
                let layout = self.dwrite.CreateTextLayout(&utf16, &format, max_w, px * 2.0)?;
                let mut metrics = DWRITE_TEXT_METRICS::default();
                layout.GetMetrics(&mut metrics)?;
                Ok((layout, metrics))
            };
            let (mut l, mut m) = layout(px)?;
            if m.widthIncludingTrailingWhitespace > max_w {
                (l, m) = layout(px * (max_w / m.widthIncludingTrailingWhitespace * 0.99).max(0.72))?;
            }

            let (w, h) = (m.width.min(max_w).ceil() as u32 + 4, m.height.ceil() as u32 + 2);
            let (texture, image) = self.texture(w, h, None)?;
            let bitmap = self.d2d.CreateBitmapFromDxgiSurface(
                &texture.cast::<IDXGISurface>()?,
                Some(&D2D1_BITMAP_PROPERTIES1 {
                    pixelFormat: D2D1_PIXEL_FORMAT {
                        format: DXGI_FORMAT_B8G8R8A8_UNORM,
                        alphaMode: D2D1_ALPHA_MODE_PREMULTIPLIED,
                    },
                    dpiX: 96.0,
                    dpiY: 96.0,
                    bitmapOptions: D2D1_BITMAP_OPTIONS_TARGET | D2D1_BITMAP_OPTIONS_CANNOT_DRAW,
                    ..Default::default()
                }),
            )?;
            let white = D2D1_COLOR_F {
                r: 1.0,
                g: 1.0,
                b: 1.0,
                a: 1.0,
            };
            self.d2d.SetTarget(&bitmap);
            self.d2d.BeginDraw();
            self.d2d.Clear(None);
            let brush = self.d2d.CreateSolidColorBrush(&white, None)?;
            self.d2d.DrawTextLayout(
                Vector2 {
                    x: 2.0 - m.left,
                    y: 1.0,
                },
                &l,
                &brush,
                D2D1_DRAW_TEXT_OPTIONS_NONE,
            );
            self.d2d.EndDraw(None, None)?;
            self.d2d.SetTarget(None);
            Ok(image)
        }
    }

    fn texture(&self, w: u32, h: u32, data: Option<&D3D11_SUBRESOURCE_DATA>) -> Result<(ID3D11Texture2D, Image)> {
        let desc = D3D11_TEXTURE2D_DESC {
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            SampleDesc: DXGI_SAMPLE_DESC { Count: 1, Quality: 0 },
            BindFlags: (D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET).0 as u32,
            ..Default::default()
        };
        unsafe {
            let (mut texture, mut view) = (None, None);
            self.device
                .CreateTexture2D(&desc, data.map(|d| d as *const _), Some(&mut texture))?;
            let texture: ID3D11Texture2D = texture.unwrap();
            self.device.CreateShaderResourceView(&texture, None, Some(&mut view))?;
            Ok((
                texture,
                Image {
                    view: view.unwrap(),
                    w: w as f32,
                    h: h as f32,
                },
            ))
        }
    }
}

impl Drop for Renderer {
    fn drop(&mut self) {
        _ = unsafe { CloseHandle(self.ready) };
    }
}

fn compile(entry: PCSTR, model: PCSTR) -> Result<Vec<u8>> {
    let source = include_str!("overlay.hlsl");
    unsafe {
        let (mut code, mut errors) = (None, None);
        let result = D3DCompile(
            source.as_ptr().cast(),
            source.len(),
            None,
            None,
            None,
            entry,
            model,
            0,
            0,
            &mut code,
            Some(&mut errors),
        );
        let bytes =
            |b: ID3DBlob| std::slice::from_raw_parts(b.GetBufferPointer().cast::<u8>(), b.GetBufferSize()).to_vec();
        if let (Err(_), Some(e)) = (&result, errors) {
            eprintln!("{}", String::from_utf8_lossy(&bytes(e)));
        }
        result?;
        Ok(bytes(code.unwrap()))
    }
}

#[test]
fn shader_compiles() {
    compile(s!("vs"), s!("vs_5_0")).unwrap();
    compile(s!("ps"), s!("ps_5_0")).unwrap();
}
