---
title: Danh mục provider
description: Chọn tài liệu lệnh có đối chiếu source cho từng AI provider của multix.
---

## Trang provider

| Provider | Bắt đầu | Dùng cho | Ràng buộc cần nhớ |
| --- | --- | --- | --- |
| Gemini | [Lệnh](/vi/commands/gemini/) | Analysis, ảnh/video và TTS | Video dùng Gemini Omni Flash và cần key đã bật billing. |
| OpenAI | [Lệnh](/vi/commands/openai/) | Ảnh, TTS và STT | Codex là driver ảnh experimental. |
| MiniMax | [Lệnh](/vi/commands/minimax/) | Ảnh, video, TTS và music | `i2i` giữ chủ thể cho scene mới, không chỉnh trực tiếp ảnh input. |
| OpenRouter | [Lệnh](/vi/commands/openrouter/) | Model ảnh, image-to-video, TTS và STT qua routing | Khung hình i2v là HTTPS URL; job có thể poll. |
| Leonardo | [Lệnh](/vi/commands/leonardo/) | Ảnh, video, upscale và account | i2i/i2v dùng Leonardo image ID có sẵn. |
| BytePlus | [Lệnh](/vi/commands/byteplus/) | Seedream, Seedance, reference video và 3D | Dùng `status` sau khi submit async. |
| Cloudflare | [Lệnh](/vi/commands/cloudflare/) | Workers AI image/speech và AI Gateway video | Video cần AI Gateway ID và Replicate token. |
| ElevenLabs | [Lệnh](/vi/commands/elevenlabs/) | Voice, speech, audio và dubbing | Dubbing có workflow job/status. |
| Fish Audio | [Lệnh](/vi/commands/fish/) | TTS qua API gốc (mặc định Drama 3), hội thoại nhiều giọng, từ điển phát âm, voice model | Model là đúng giá trị header `model`; tách biệt với model `fish-audio/*` của OpenRouter và giá của chúng. |
| VieNeu | [Lệnh](/vi/commands/vieneu/) | TTS tiếng Việt trên Cloud API v4 (hosted): đồng bộ, stream pcm/ulaw, job bất đồng bộ, giọng v4; hoặc server v3 Turbo của bạn (`--mode local`) có clone giọng | Id giọng theo từng engine, và hai chế độ không bao giờ tự chuyển sang nhau. Job bất đồng bộ dùng lại một `Idempotency-Key`, nên thử lại không bị tính phí hai lần. Tính bằng token của gói, không định giá bằng USD. |
| fal.ai | [Lệnh](/vi/commands/fal/) | Bất kỳ model queue nào, cộng lệnh tiện lợi image/video | Status/result dùng app id của model (hai segment đầu path), không phải model id đầy đủ. |
| WaveSpeedAI | [Lệnh](/vi/commands/wavespeed/) | Seed3D 2.0, Tripo H3.1, Hunyuan3D Rapid, Meshy và job tổng quát | Không gửi lại một lần submit tính phí có trạng thái không rõ; tiếp tục bằng `status`. |
| Atlas Cloud | [Lệnh](/vi/commands/atlascloud/) | Mọi model: ảnh, chỉnh sửa ảnh, video, âm thanh và 3D | Đầu vào được kiểm tra theo schema của từng model; `--async` cùng `status --wait --download` để tiếp tục job. |
| Replicate | [Lệnh](/vi/commands/replicate/) | Bất kỳ model nào qua API trực tiếp, cộng lệnh tiện lợi image/video | Model cộng đồng cần version; tiếp tục hoặc hủy job theo prediction ID. |
| Runway | [Lệnh](/vi/commands/runway/) | Video Gen-4.5 / Gen-4 Turbo và ảnh Gen-4 | `video` chỉ in task ID trừ khi có `--wait`; tiếp tục bằng `status <id> --wait --download`. |
| HeyGen | [Lệnh](/vi/commands/heygen/) | Video Agent (tạo video từ prompt), video avatar theo kịch bản, dịch video, lipsync, TTS, template | Credit API tính riêng với gói web của HeyGen; dùng `status --type` khớp với job (`agent` nhận session ID). |
| Sume | [Lệnh](/vi/commands/sume/) | Mọi model ảnh hoặc video trong catalog của Sume, gồm lip-sync và phụ đề | Không có model mặc định: truyền `-m` hoặc đặt `SUME_*_MODEL`; job chạy bất đồng bộ trừ khi có `--wait`, và `cancel` chỉ dùng được khi job còn trong hàng đợi. |
| TopView | [Lệnh](/vi/commands/topview/) | Video marketing sản phẩm, avatar nói và avatar cầm sản phẩm, ảnh sản phẩm; các model của API Platform | Hai API với key và số dư riêng (Legacy tính credit, Platform tính USD); không có endpoint hủy, nên task đã gửi sẽ bị tính phí. |
| ToAPIs | [Lệnh](/vi/commands/toapis/) | Model ảnh và video của nhiều nhà cung cấp bằng một key | Là bên bán lại, không phải nhà phát triển model; kết quả hết hạn sau 30 ngày nên được tải về ngay. |
| IteraCompute | [Lệnh](/vi/commands/iteracompute/) | Tạo và chỉnh sửa ảnh trả theo lượng dùng từ nhiều nhà cung cấp bằng một key | Cổng API hỗ trợ báo giá trực tiếp `POST /v1/images/price-estimate` và khám phá `GET /v1/models` không cần key. |
| Meta | [Lệnh](/vi/commands/meta/) | Tạo và chỉnh sửa ảnh Muse Image 2, video có âm thanh Muse Video 2, chuyển giọng nói thành văn bản Muse Voice Transcribe, phân đoạn SAM 3.1 | Chính là nhà phát triển model; danh sách `GET /v1/models` theo key được dùng cho `multix models --live`. Muse Video 2 không dùng được qua API từ Illinois hoặc Texas. |

Chạy `multix <provider> --help` và `--help` của từng subcommand trước khi tự
động hóa. Đó là nguồn chuẩn cho option và default hiện tại.
