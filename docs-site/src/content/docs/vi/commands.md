---
title: Tổng quan lệnh
description: Chọn nhóm lệnh multix phù hợp với workflow media của bạn.
---

## Các lệnh cấp cao nhất

| Lệnh | Dùng cho |
| --- | --- |
| `multix check` | Kiểm tra tool, credential, Gemini connectivity và Codex image; dòng đầu hiện version multix đang cài (cũng có `multix --version`). Sidebar dashboard và server info của MCP hiện version đang deploy. |
| `multix skills` | Liệt kê các agent skill đi kèm multix, hoặc in một skill (`multix skills <tên>`): cách dùng lệnh, best practice, lỗi thường gặp và troubleshooting. `multix -V` in version và nơi agent nên bắt đầu (`multix guide`, `multix models --ready`, `multix skills`). |
| [Gemini](/vi/commands/gemini/) | Phân tích, transcript, extract, tạo ảnh, tạo/chỉnh sửa/nối dài video và Gemini TTS. |
| [OpenAI](/vi/commands/openai/) | Tạo/chỉnh ảnh, Codex image driver, TTS và transcription. |
| [MiniMax](/vi/commands/minimax/) | Ảnh/video, i2i giữ chủ thể, speech và music. |
| [OpenRouter](/vi/commands/openrouter/) | Image generation/editing, image-to-video async, TTS và STT qua routing. |
| [Leonardo](/vi/commands/leonardo/) | Account, models, ảnh/video, upscale và trạng thái job. |
| [BytePlus](/vi/commands/byteplus/) | Seedream, Seedance, reference video và 3D. |
| [Cloudflare](/vi/commands/cloudflare/) | Workers AI image/speech và video job qua AI Gateway. |
| [ElevenLabs](/vi/commands/elevenlabs/) | Voice, TTS, clone, STT, music, SFX, dubbing và isolation. |
| [Fish Audio](/vi/commands/fish/) | TTS qua API gốc của Fish Audio (mặc định Drama 3), hội thoại nhiều giọng, từ điển phát âm và voice model. |
| [VieNeu](/vi/commands/vieneu/) | TTS tiếng Việt trên VieNeu Cloud API v4 (hosted): một file, stream pcm/ulaw, job bất đồng bộ tiếp tục được, và danh mục giọng v4; hoặc server VieNeu-TTS v3 Turbo của bạn với `--mode local`. |
| [fal.ai](/vi/commands/fal/) | Bất kỳ model queue nào của fal, cộng lệnh tiện lợi image/video. |
| [Atlas Cloud](/vi/commands/atlascloud/) | Bất kỳ model Atlas Cloud nào: ảnh, chỉnh sửa ảnh, video, âm thanh, 3D và prediction bất đồng bộ có thể tiếp tục. |
| [Replicate](/vi/commands/replicate/) | Bất kỳ model Replicate nào qua API trực tiếp, lệnh tiện lợi image/video, cùng status/cancel prediction. |
| [Runway](/vi/commands/runway/) | Video Gen-4.5 và Gen-4 Turbo, ảnh Gen-4, cùng status/cancel task. |
| [HeyGen](/vi/commands/heygen/) | Video Agent tạo video từ prompt, video avatar theo kịch bản, dịch video, lipsync và TTS. |
| [Sume](/vi/commands/sume/) | Ảnh và video (gồm lip-sync và phụ đề) từ catalog model của Sume với một key, ước tính chi phí trước khi chạy, cùng status/cancel job. |
| [TopView](/vi/commands/topview/) | Video marketing sản phẩm, avatar nói, avatar cầm sản phẩm và ảnh sản phẩm (Legacy API), cùng các model của API Platform như Seedance, Wan và GPT Image 2. |
| [Generate](/vi/commands/generate/) | Ảnh, video, lip-sync, upscale và 3D trên 15 provider với một bộ flag, routing tường minh và kiểm tra input trước mọi request. |
| [WaveSpeedAI](/vi/commands/wavespeed/) | Model 3D với Seed3D 2.0, Tripo H3.1, Hunyuan3D và Meshy, chạy model bất kỳ theo ID, tải tệp lên và prediction tiếp tục được. |
| [ToAPIs](/vi/commands/toapis/) | Model ảnh và video của nhiều nhà cung cấp (Seedance, Veo, Kling, Wan, gpt-image, ảnh Gemini, Seedream, Flux) bằng một key qua bên bán lại ToAPIs, kèm báo giá và status tác vụ. |
| [IteraCompute](/vi/commands/iteracompute/) | Tạo và chỉnh sửa ảnh trả theo lượng dùng (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) bằng một key qua cổng IteraCompute, kèm ước tính chi phí trước khi chạy. |
| [Meta](/vi/commands/meta/) | Meta Model API bằng một key: tạo và chỉnh sửa ảnh với Muse Image 2, video có âm thanh với Muse Video 2, chuyển giọng nói thành văn bản với Muse Voice Transcribe, phân đoạn với Segment Anything Model 3.1, và danh sách trực tiếp các model mà key gọi được. |
| [Speech](/vi/commands/speech/) | Text-to-speech trên Gemini, OpenAI, ElevenLabs, MiniMax, Atlas Cloud hoặc Fish Audio với một bộ flag, kiểm tra khả năng của model và fallback phải tự bật. |
| [Scene](/vi/commands/scene/) | Audio hội thoại nhiều nhân vật: voice profile, take được cache theo từng câu, duyệt take và xuất stem. |
| [Danh mục](/vi/commands/catalog/) | So sánh provider và model trước khi chạy: giá theo từng cấu hình kèm nguồn và ngày kiểm tra, usage của bạn qua multix, rating, review và ghi chú use case. |
| `multix media` | Tối ưu, cắt và batch file bằng ffmpeg/ImageMagick. |
| `multix doc` | Chuyển tài liệu sang Markdown qua Gemini. |
| `multix update` | Tự cập nhật multix lên version mới nhất, hoặc một version cụ thể đã publish. |

Chạy `multix <group> --help` trước khi tự động hóa. Model và yêu cầu billing của
provider có thể thay đổi độc lập với CLI.

```bash
multix --help
multix gemini --help
multix openai generate --help
```

Xem [danh mục provider](/vi/commands/providers/) để so sánh nhóm lệnh và chọn
trang provider.

## Tự cập nhật

```bash
multix update [--check] [--tag <tag>] [--dry-run] [-v]
```

Tự nhận diện cách `multix` được cài (npm, pnpm, yarn hoặc bun global) dựa
trên path của binary đang chạy, rồi chạy đúng lệnh cài tương ứng. `--check`
chỉ so sánh version hiện tại với npm registry, không cài đặt. `--tag <tag>`
cài một dist-tag như `beta` và luôn cài tag đó, bỏ qua so sánh "đã up to
date" áp dụng cho luồng `latest` mặc định. `--dry-run` in lệnh cài đặt thay
vì chạy.
