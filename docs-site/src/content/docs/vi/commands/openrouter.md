---
title: Lệnh OpenRouter
description: Tạo ảnh qua routing, submit, poll hoặc download job image-to-video, chuyển văn bản thành giọng nói và chuyển giọng nói thành văn bản.
---

Lệnh OpenRouter cần `OPENROUTER_API_KEY`. Chạy `multix openrouter video-models`
để xem video model ID có sẵn, `multix openrouter speech-models` để xem
speech model ID và `multix openrouter transcription-models` để xem
transcription model ID.

## Ảnh

```bash
multix openrouter generate \
  --prompt "Retro robot in a rainy city" \
  --model google/gemini-3.1-flash-image \
  --aspect-ratio 16:9 --output robot.png

multix openrouter i2i \
  --prompt "Make it cyberpunk" --ref ./photo.jpg \
  --model google/gemini-2.5-flash-image --output cyberpunk.png
```

Ảnh tham chiếu nhận local path hoặc URL. `--strength` chỉ áp dụng cho model
Recraft i2i. Nếu cấu hình, `OPENROUTER_FALLBACK_MODELS` áp dụng cho generate
và image-to-image. Model chỉ-ảnh (ví dụ
`openai/gpt-image-2.6-flare`) chạy qua endpoint `/api/v1/images` của OpenRouter;
multix tự retry ở đó khi chat completions từ chối model. Endpoint đó bỏ qua
`--strength` và `OPENROUTER_FALLBACK_MODELS`.

## Job image-to-video

Lệnh `image-to-video` (viết tắt là `i2v`) chạy bất đồng bộ. Chọn một trong hai cách
truyền ảnh sau.

- Đặt khung hình đầu bằng `--image-url <HTTPS>`. Có thể thêm khung hình cuối
  bằng `--last-frame-url <HTTPS>`.
- Để hướng dẫn tạo hình, lặp `--ref-image <pathOrUrl>` theo thứ tự mong muốn.
  CLI nhận tệp trên máy và URL HTTPS công khai rồi gửi qua `input_references`.

Với `multix_run` trên máy chủ, truyền các URL HTTPS công khai theo thứ tự trong
`inputs["ref-image"]`. Máy chủ không nhận đường dẫn cục bộ trong `options`.

Nếu model hỗ trợ tùy chọn âm thanh, dùng `--generate-audio` để bật hoặc
`--no-generate-audio` để tắt. Bỏ qua cả hai để dùng mặc định của nhà cung cấp.
Lệnh `--dry-run` chỉ kiểm tra yêu cầu, không xác nhận quyền truy cập theo khu vực.

Lưu mã tác vụ để kiểm tra bằng `video-status`. Tùy chọn `--download` chờ tác vụ
hoàn tất rồi tải video về.

```bash
multix openrouter i2v \
  --prompt "Camera pans left" \
  --image-url https://example.com/first-frame.jpg \
  --last-frame-url https://example.com/last-frame.jpg \
  --model google/veo-3.1

multix openrouter video-status <jobId> --download --output clip.mp4
```

Ví dụ sau dùng hai ảnh tham chiếu theo thứ tự.

```bash
multix openrouter i2v \
  --model meta/muse-video-2 --duration 30 --resolution 720p --generate-audio \
  --prompt "Product rotates slowly" \
  --ref-image ./front.jpg --ref-image https://example.com/side.jpg
```

Thêm `--estimate` để xem chi phí dự kiến trước khi gửi. Với ảnh tham chiếu,
Muse Video 2 tính theo số giây đầu ra ở 720p. Lệnh hỗ trợ dự toán từ 4 đến 30 giây.

Thêm `--wait` để chờ kết quả ngay khi gửi lệnh.

## Chuyển văn bản thành giọng nói

`tts` gửi một request tới `/api/v1/audio/speech` của OpenRouter. Model mặc
định là `google/gemini-3.8-flash-tts` (đổi bằng `--model` hoặc
`OPENROUTER_TTS_MODEL`). Truyền văn bản bằng `--text` (alias `--prompt`),
`--text-file`, hoặc `--turns-file`: một mảng JSON
`{"text", "voice"?, "instructions"?}` cho model nhiều người nói.

OpenRouter nhận các lượt thoại cho Gemini TTS và cho các model Fish Audio trừ
S1. Tag `<|speaker:N|>` gốc của Fish bị từ chối trên OpenRouter, vì tham số
`voice` duy nhất của nó không mang được mảng `reference_id` mà các tag trỏ tới;
hãy dùng `--turns-file`, hoặc
[`multix fish tts`](/vi/commands/fish/#hội-thoại-nhiều-giọng) cho route gốc.
Lượt thoại cho `fish-audio/s1` cũng bị từ chối.

```bash
multix openrouter tts --text "Xin chào" \
  --model google/gemini-3.8-flash-lite-tts --voice Kore --output hello.wav

multix openrouter speech-models                     # catalog trực tiếp
multix openrouter speech-models --model elevenlabs/eleven-v4   # voice của model
multix openrouter generation <generation-id>        # chi phí ghi nhận sau
```

- Model và voice được kiểm tra với speech catalog trực tiếp trước request trả
  phí; sai model hoặc voice sẽ báo lỗi kèm các lựa chọn hợp lệ.
  `--no-model-check` bỏ qua bước này cho model OpenRouter chưa liệt kê.
- Model Google Gemini và ElevenLabs bắt buộc `--voice` (Gemini: `Kore`,
  `Puck`, ...; ElevenLabs: `sarah`, `george`, ...). Fish Audio
  `fish-audio/drama-3` chạy được không cần voice.
- `--format auto` ghi WAV cho model chỉ trả pcm (Gemini, HeyGen) và MP3 cho
  model khác. `wav` là pcm được bọc header WAV ở máy local (24 kHz mono trừ
  khi OpenRouter báo rate khác, hoặc `--sample-rate`). Gemini từ chối `mp3`;
  MiniMax chỉ trả `mp3`.
- `--instructions` chỉnh giọng điệu, tốc độ, cảm xúc khi model hỗ trợ;
  `--provider-options`, `--zdr` và `--deny-data-collection` điều khiển routing.
- Request không bao giờ được thử lại, vì request thứ hai là một lần tạo trả
  phí nữa. Kết nối bị ngắt sau khi OpenRouter có thể đã nhận request sẽ báo
  `UNKNOWN_REMOTE_STATE`; kiểm tra `multix openrouter generation <id>` hoặc
  openrouter.ai/activity trước khi gửi lại.
- Sau khi lưu audio, CLI đợi tối đa `--cost-wait` giây (mặc định 20, tối đa
  120) để OpenRouter báo chi phí; `--no-cost` bỏ qua bước này. Với `--json`,
  kết quả gồm generation ID, chi phí, voice, định dạng, kích thước, SHA-256 và
  thời lượng (chỉ pcm/WAV); giá trị chưa biết là `null`.
- `input_chars` và `input_utf8_bytes` cho biết độ dài văn bản được đọc. Các
  model Fish Audio (`fish-audio/*`) tính phí theo byte UTF-8, nên
  `estimated_cost_usd` của chúng bằng giá trong catalog nhân với
  `input_utf8_bytes`; các model tính theo đầu vào khác dùng số ký tự. Văn bản
  có dấu có nhiều byte hơn ký tự. API Fish Audio gốc xem tại
  [Fish Audio](/vi/commands/fish/).

## Chuyển giọng nói thành văn bản

`transcribe` gửi một request tới `/api/v1/audio/transcriptions` của
OpenRouter. Model mặc định là `openai/whisper-large-v3-turbo` (đổi bằng
`--model` hoặc `OPENROUTER_STT_MODEL`). `--input` là file audio local, được
upload dạng multipart (tối đa 25 MB), hoặc một URL http(s) công khai để
provider tự tải; không phải provider nào cũng nhận URL. Khi chạy qua remote MCP server, URL
được server tải về rồi upload dạng file, nên giới hạn 25 MB vẫn áp dụng. Định
dạng lấy từ phần mở rộng của file hoặc `--audio-format`.

```bash
multix openrouter transcribe --input meeting.mp3 --language en --json

multix openrouter transcription-models              # catalog trực tiếp kèm giá
multix openrouter transcription-models --model google/gemini-3.5-transcribe
```

- Model được kiểm tra với transcription catalog trực tiếp (Whisper, GPT-4o
  transcribe, Gemini Transcribe, ElevenLabs Scribe, Voxtral, Deepgram,
  AssemblyAI, ...) trước request trả phí; `--no-model-check` bỏ qua bước này.
  `multix models --task transcription` cũng liệt kê các model này.
- `--language` nhận mã ISO-639 (`en`, `ja`) hoặc tag như `en-US`; nếu bỏ
  trống, ngôn ngữ được tự nhận diện.
- Transcript được lưu thành `openrouter_transcript_<stamp>.txt` trong thư mục
  output và sao chép tới `--output` nếu có. Chế độ text chỉ in đường dẫn,
  không bao giờ in nội dung transcript.
- Request không bao giờ được thử lại. Kết nối bị ngắt sau khi đã gửi, trang
  lỗi 5xx của gateway, hoặc không có phản hồi trong `--timeout` giây (mặc định
  300, tối đa 3600) sẽ báo `UNKNOWN_REMOTE_STATE`. Trước khi gửi lại, kiểm tra
  `multix openrouter generation <id>` nếu lỗi có nêu generation, nếu không thì
  xem openrouter.ai/activity. Tăng `--timeout` cho audio dài.
- `--cost-wait` và `--no-cost` hoạt động như với `tts`. Với `--json`, kết quả
  gồm văn bản, ngôn ngữ nhận diện được, thời lượng audio, generation ID, chi
  phí và nguồn của chi phí, cùng kích thước và SHA-256 của input (URL được
  hiển thị không kèm query string); giá trị chưa biết là `null`.
