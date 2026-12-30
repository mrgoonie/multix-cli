---
title: Lệnh fal.ai
description: Chạy bất kỳ model queue nào của fal.ai với file cục bộ và job tách rời, hoặc dùng lệnh image, video và text-to-speech với input có kiểu và default hợp lý.
---

Các lệnh fal.ai dùng `FAL_KEY` và chuyển sang `FALAI_KEY` nếu `FAL_KEY` chưa được đặt hoặc để trống.
`run` chấp nhận mọi ID model của fal. Các lệnh `image`, `video`, `tts` và `3d` có sẵn giá trị mặc định và tự động tải tệp kết quả.

```bash
multix fal run fal-ai/flux/schnell --input '{"prompt":"a cyberpunk cat"}'
multix fal run fal-ai/flux/schnell --input @input.json
```

`--input` nhận JSON inline hoặc `@path/to/file.json`. Mặc định lệnh sẽ poll
đến khi hoàn thành và download mọi media URL tìm thấy trong kết quả;
`--no-download` in kết quả JSON thay vì download, còn `--output-dir <dir>`
chọn thư mục tải về (mặc định `MULTIX_OUTPUT_DIR` hoặc `./multix-output`).
Tiến trình được in ra stderr, nên stdout chỉ chứa JSON kết quả, receipt hoặc
đường dẫn các file đã lưu.

## File cục bộ

Model fal nhận media dưới dạng URL mà fal truy cập được. `--file field=path`
upload file cục bộ lên fal storage trước, rồi ghi URL của nó vào trường `field`
của input, nên bạn không phải tự host clip:

```bash
multix fal run fal-ai/mmaudio-v2 \
  --input '{"prompt":"soft rain on a window","duration":8}' \
  --file video_url=./shot.mp4

multix fal run fal-ai/hunyuan-video-foley \
  --input '{"text_prompt":"footsteps on gravel"}' \
  --file video_url=./shot.mp4 --detach
```

- Lặp lại `--file` cho nhiều trường. `a.b=path` đặt trường lồng nhau,
  `field[]=path` thêm vào cuối một mảng (sau các URL đã có trong `--input`).
  Giá trị từ `--file` thay thế cùng trường trong `--input`.
- Không cần `--input` khi `--file` đã đủ toàn bộ input.
- Chỉ file bạn chỉ định mới được upload; input JSON không bao giờ bị quét để
  tìm đường dẫn. Mọi file được kiểm tra trước lần upload đầu tiên: phải tồn
  tại, đọc được, không rỗng, là file ảnh, video hoặc audio (png, jpg, webp,
  gif, mp4, mov, webm, mkv, wav, mp3, m4a, flac, ogg, ...) và không vượt quá
  `FAL_MAX_UPLOAD_MB` (mặc định 1024). Cùng một đường dẫn chỉ upload một lần.
- Để upload mà không chạy model, dùng `fal upload`. stdout chỉ chứa JSON:

```bash
multix fal upload ./shot.mp4
# {"url":"https://v3b.fal.media/files/...","mime_type":"video/mp4","size_bytes":70180,"file_name":"shot.mp4"}
```

:::caution[File đã upload là công khai theo link]
Ai có URL fal storage cũng mở được file, và fal quyết định file được giữ bao
lâu: multix không đặt được thời hạn hay xóa file. Đừng upload media mà bạn
không muốn chia sẻ. Việc upload dùng cùng luồng với `@fal-ai/client` chính thức
(initiate qua `rest.fal.ai`, rồi PUT lên một URL đã ký sẵn; file trên 90 MB
được gửi theo từng phần 10 MB). Khóa fal chỉ được gửi tới `https://rest.fal.ai`;
URL upload đã ký không bao giờ nhận key và không bao giờ được in ra.
:::

## Job tách rời (submit rồi resume)

`--detach` trả về ngay khi fal đã đưa job vào hàng đợi, không poll, và in ra
một receipt:

```bash
multix fal run fal-ai/mmaudio-v2 --input @mmaudio.json --file video_url=./shot-01.mp4 --detach
```

```json
{
  "provider": "fal",
  "model": "fal-ai/mmaudio-v2",
  "request_id": "01a173ff-f807-7733-87ed-013873a72fb8",
  "status": "IN_QUEUE",
  "submitted_at": "2026-10-25T16:58:37.444Z",
  "input_hash": "sha256:675b…",
  "status_command": "multix fal status fal-ai/mmaudio-v2 01a173ff-…",
  "result_command": "multix fal result fal-ai/mmaudio-v2 01a173ff-… --download",
  "receipt_path": "/home/you/.multix/fal/requests/01a173ff-….json"
}
```

Chạy hai lệnh này sau đó, từ shell bất kỳ, để kiểm tra và lấy kết quả. Chúng
chỉ đọc: không bao giờ submit lại job, nên không tốn thêm phí. Có thể submit
nhiều shot theo cách này rồi lần lượt lấy kết quả.

Với `--detach`, receipt được lưu ở
`~/.multix/fal/requests/<request_id>.json`; `--receipt <path>` lưu vào đường
dẫn đó, và cũng dùng được khi không có `--detach` để một lần chạy bị kill khi
đang chờ vẫn resume được. Không có hai flag này thì `fal run` không ghi file
nào, còn request id được in ra stderr ngay khi fal nhận job. Receipt được ghi
nguyên tử với mode 0600 ngay sau khi fal nhận job. Receipt chỉ chứa các id,
trạng thái lúc submit và SHA-256 của input, không bao giờ chứa input, các URL
trong đó hay key. multix không tự xóa receipt cũ.

Nếu submit thất bại theo cách không chứng minh được là fal đã từ chối (kết nối
bị đứt trước khi fal trả lời, lỗi gateway 5xx, hoặc trả lời thành công nhưng
không có request id dùng được), multix không biết fal đã nhận job hay chưa.
Lệnh dừng với `UNKNOWN_REMOTE_STATE`
(exit 6 khi dùng `--json`) thay vì submit lại: hãy kiểm tra
[danh sách request trên fal](https://fal.ai/dashboard/requests) trước khi
submit lần nữa. fal không có idempotency key, nên multix không bao giờ tự
retry một lần submit.

## Ảnh

```bash
multix fal image "a cyberpunk cat" \
  [-m <model>] [--image-size square_hd] [-n 1] [--seed <n>] \
  [--negative-prompt <text>] [--output <path>] [--no-download] [-v]
```

Model mặc định là `fal-ai/flux/schnell` (ghi đè bằng `-m` hoặc `FAL_IMAGE_MODEL`).

## Video

```bash
multix fal video "a dancer under neon lights" \
  [-m <model>] [--image-url <https-url>] [--duration <n>] \
  [--aspect-ratio 16:9] [--seed <n>] [--no-download] [--wait-timeout 900000] [-v]
```

Nếu không truyền `-m`, model mặc định phụ thuộc vào `--image-url`:

- Text-to-video: `fal-ai/kling-video/v1.6/standard/text-to-video` (ghi đè bằng `FAL_VIDEO_MODEL`).
- Image-to-video (khi có `--image-url`): `fal-ai/kling-video/v1.6/standard/image-to-video` (ghi đè bằng `FAL_VIDEO_IMAGE_MODEL`).

### Kling 4.5 Preview

Dùng `fal run` để truyền đúng các trường của từng endpoint. Lệnh thử
[reference-to-video](https://fal.ai/models/kling/v4.5-preview/reference-to-video/api)
sau chạy ngoại tuyến, không tải ảnh từ các URL giả và không cần key.

```bash
multix fal run kling/v4.5-preview/reference-to-video \
  --input '{"prompt":"@Image1 runs across @image_2","image_urls":["https://example.invalid/fox.png","https://example.invalid/field.png"],"duration":10,"resolution":"480p","aspect_ratio":"16:9"}' \
  --max-cost 0.66 --dry-run --json
```

- Truyền `prompt` có nội dung và 1–9 ảnh theo thứ tự trong `image_urls`.
  Gọi ảnh đầu là `@Image1` hoặc `@image_1`, ảnh thứ hai là `@Image2` hoặc
  `@image_2`. Mô tả vai trò từng ảnh. Bản ước tính lưu ý những ảnh chưa được
  nhắc tới. Nếu số thứ tự ngoài danh sách, Multix chặn gửi yêu cầu.
- fal ghép các ảnh tham chiếu thành một khung hình đầu. Số thứ tự chỉ dùng
  để gọi đúng ảnh, không ấn định thời điểm xuất hiện. Để chỉ định chính xác
  khung đầu hoặc cuối, dùng `image-to-video` với `start_image_url`,
  `end_image_url` hoặc cả hai. `aspect_ratio` mặc định là `auto` với ảnh
  tham chiếu và `16:9` với văn bản.
- Mỗi ảnh cần có hai cạnh ≥300 px, tỉ lệ rộng/cao từ 0,4 đến 2,5 và dung
  lượng ≤30 MiB. Trên CLI, lặp lại `--file 'image_urls[]=./fox.png'` để thêm
  tệp sau các URL trong `--input`. Multix kiểm tra dung lượng tệp và đọc kích
  thước ảnh PNG, JPEG và WebP. Kích thước và dung lượng ảnh qua URL HTTP(S)
  vẫn chưa xác định vì bước kiểm tra không tải ảnh.
- Với MCP `multix_run` hoặc REST `POST /api/v1/jobs`, dùng `command: "fal run"`,
  `args: ["kling/v4.5-preview/reference-to-video"]` và cùng **chuỗi** JSON
  trong `options.input`. Đặt `estimate: true` để xem giá mà không khởi chạy
  job. Dùng `max_cost_usd` để giới hạn chi phí mỗi lượt.

```bash
multix fal run kling/v4.5-preview/text-to-video \
  --input '{"prompt":"A red fox trots across a snowy meadow","duration":5,"resolution":"480p"}' --estimate
multix fal run kling/v4.5-preview/image-to-video --file start_image_url=./frame.png \
  --input '{"duration":5,"resolution":"1080p"}' --estimate
multix fal run kling/v4.5-preview/draft-to-video --input '{"draft_id":"<draft_id>"}' --estimate
```

Khi tạo video, chọn 3–45 giây nguyên và `480p` hoặc `1080p`. Bỏ qua `duration`
thì mặc định là 10 giây, bỏ qua `resolution` thì mặc định là `1080p`. Nếu đặt
`duration: null`, model suy ra thời lượng từ prompt (30 giây nếu không nhận
ra), nên giá chưa xác định và `--max-cost` chặn lượt chạy.

| Giá fal kiểm tra ngày 2026-12-27 | USD mỗi giây đầu ra | 10 giây |
|---|---:|---:|
| Bản nháp 480p | $0.066 | $0.66 |
| Tạo thẳng 1080p | $0.246 | $2.46 |
| [Chuyển bản nháp lên 1080p](https://fal.ai/models/kling/v4.5-preview/draft-to-video/api) | thêm $0.246 | $3.12 gồm cả bản nháp |

Giữ `draft_id` và `draft_expires_at` (thời gian Unix tính bằng mili giây) của
bản nháp 480p. Dùng cùng tài khoản fal để chuyển đổi trước khi hết hạn.
Có thể truyền thời điểm hết hạn cùng ID trong `--input` để kiểm tra tại chỗ.
Multix chỉ gửi ID đến fal và không tự gửi yêu cầu tính phí riêng này. Chỉ có
ID thì chưa biết thời lượng tính phí, nên `--estimate` trả về `unknown` và
`--max-cost` chặn chuyển đổi.

## Giọng nói (text-to-speech)

`fal tts` ánh xạ các flag có kiểu vào đúng schema input của từng model, rồi
dùng cùng luồng queue với `run` (một lần submit, không bao giờ retry, receipt
với `--detach`, polling, download).

```bash
multix fal tts "Xin chào các bạn" --voice Puck --style "ấm áp, chậm rãi"
multix fal tts --text-file script.txt -m google/gemini-3.8-flash-lite-tts
multix fal tts "Hello" -m elevenlabs/tts/eleven-v4-turbo --format pcm_16000 --language en
multix fal tts "Hello" -m elevenlabs/tts/eleven-v4 --format opus_48000_64 --detach
```

Các model đã kiểm chứng (`multix fal voices` liệt kê; `multix fal voices <model>`
in input có kiểu dạng JSON):

| Model | Field văn bản | Giọng | Style | Ngôn ngữ | Định dạng | Output |
|---|---|---|---|---|---|---|
| `google/gemini-3.8-flash-tts` (mặc định) | `prompt` | 30 giọng có tên (mặc định `Kore`) | `--style` | — | — | wav |
| `google/gemini-3.8-flash-lite-tts` (độ trễ thấp) | `prompt` | như trên | `--style` | — | — | wav |
| `elevenlabs/tts/eleven-v4` | `text` (≤ 5000 ký tự) | tên hoặc voice id bất kỳ (mặc định `Rachel`) | — | `--language` | `--format` (`mp3_*`, `pcm_*`, `opus_*`, `ulaw_8000`, ...) | theo định dạng |
| `elevenlabs/tts/eleven-v4-turbo` (độ trễ thấp) | như trên | như trên | — | `--language` | như trên | theo định dạng |

- Truyền văn bản một lần: positional, `--text` hoặc `--text-file` (UTF-8, tối
  đa 1 MB; BOM và một dòng trống cuối file được bỏ). Văn bản rỗng bị từ chối.
- Flag mà model không có field tương ứng (`--style` với ElevenLabs, `--format`
  với Gemini), giọng ngoài danh sách của model, hoặc định dạng ngoài enum sẽ
  lỗi `INVALID_INPUT` trước khi gửi bất cứ gì. `--input` thêm field khác
  (`stability`, `seed`, ...); một field được đặt bởi cả flag và `--input` là
  lỗi. Giá trị truyền qua `--input` được kiểm tra như flag: độ dài văn bản (đếm
  theo ký tự), danh sách giọng, enum `output_format` và mã ngôn ngữ (`en`, `vi`,
  `pt-BR`).
- Hội thoại nhiều người nói của Gemini truyền qua `--input` thay cho văn bản:
  đúng hai `speakers` với `speaker_id` khác nhau và giọng thuộc danh sách, cùng
  một hoặc nhiều `turns`, mỗi lượt gọi tên một trong hai người nói và có `text`
  không rỗng. `--voice` và văn bản bị từ chối khi có hội thoại. Hội thoại sai
  cấu trúc bị từ chối trước khi vào hàng đợi nên không tốn phí.

  ```bash
  multix fal tts --input '{"speakers":[{"speaker_id":"A","voice":"Kore"},{"speaker_id":"B","voice":"Puck"}],"turns":[{"speaker_id":"A","text":"Xin chào!"},{"speaker_id":"B","text":"Chào bạn."}]}'
  ```
- Đặt model mặc định bằng `FAL_TTS_MODEL`.
- Endpoint TTS khác của fal dùng được khi bạn chỉ rõ field:
  `multix fal tts "hi" -m <model> --text-field input [--voice-field speaker --voice anna]`.
  multix không bao giờ đoán schema. `multix fal voices --live` liệt kê catalog
  text-to-speech đang có trên fal (không cần key) và đánh dấu model chưa kiểm chứng.

Audio được lưu thành `fal-<request_id>-01.<ext>`, phần mở rộng lấy từ chính
các byte: WAV, MP3, Ogg/Opus, FLAC, M4A, AAC, WebM và AIFF được nhận ra qua
header, bất kể URL hay Content-Type ghi gì. Định dạng thô không có header
(`pcm_*` → `.pcm`, `ulaw_8000` → `.ulaw`, `alaw_8000` → `.alaw`) được đặt tên
theo định dạng đã yêu cầu. File rỗng, trang lỗi, WAV chỉ có header mà không có
mẫu âm thanh, WAV bị cắt ngắn hơn số byte mẫu mà kích thước `data` và RIFF khai báo, hoặc byte không đúng container fal khai báo sẽ bị từ chối và không để lại file nào. `fal result <model> <id>
--download` áp dụng cùng các kiểm tra cho job giọng nói; với định dạng thô hãy
thêm `--format <fmt>` (`result_command` trong receipt của `--detach` đã có sẵn),
nếu không thì không thể đặt tên cho các byte không có header.

## Status và result

Dùng để resume một job đã submit ở nơi khác, hoặc sau khi lệnh
`run`/`image`/`video` timeout — lỗi timeout luôn kèm request ID cho chính
mục đích này.

```bash
multix fal status <model> <requestId>
multix fal result <model> <requestId> [--download] [--output-dir <dir>] [--format <fmt>]
```

`status` in trạng thái hàng đợi của fal (`IN_QUEUE`, `IN_PROGRESS` hoặc
`COMPLETED`) dưới dạng JSON. Job thất bại sẽ hiện thành lỗi khi gọi `result`.

`<model>` chỉ cần resolve đúng fal "app id" (hai segment đầu tiên trong path,
ví dụ `fal-ai/kling-video`); model id đầy đủ dùng cho `run`, `image`, `video`
cũng dùng được ở đây.

## Ghi chú

- Auth header là `Authorization: Key <key>`; base URL là
  `https://queue.fal.run` (ghi đè bằng `FAL_BASE_URL`).
- Submit dùng model id đầy đủ; endpoint status/result của queue lại dùng app id
  (owner/alias).
- Key chỉ được gửi tới `status_url` / `response_url` trong response của submit
  khi URL có cùng origin (scheme, host và port) với `FAL_BASE_URL`, hoặc là
  `https://queue.fal.run` với port mặc định. URL khác bị từ chối bằng lỗi
  provider nêu tên host, trước khi key được gửi. Response của submit thiếu các
  URL này cũng báo lỗi provider.
- Polling bị giới hạn bởi `--wait-timeout` (deadline theo thời gian thực, đơn
  vị mili-giây) và tự retry lỗi network, 408, 429 (chờ theo `Retry-After`, không bao giờ quá hạn chót)
  và phản hồi 5xx (trừ 501 và 505) khi poll trạng thái. Lần lấy kết quả sau khi
  job hoàn tất retry các lỗi đó trừ 500 và 504, là mã fal trả về khi chính job
  thất bại. Timeout của từng request poll trạng thái bằng thời gian còn lại trước
  hạn chót (tối thiểu 10 giây, tối đa 120 giây). Khi timeout hoặc gặp lỗi
  không khôi phục được, lệnh in request ID để bạn resume bằng
  `multix fal status` hoặc `multix fal result`.
- Trích xuất media ưu tiên các field kết quả đã biết (`images[].url`,
  `video.url`, `image.url`, `audio.url`) trước khi rơi về quét chung toàn bộ
  payload kết quả.

## Tạo mô hình 3D

`multix fal 3d` hỗ trợ Tripo H3.1, Hi3D v3.0/v2.1, Hunyuan 3.1 Pro/Rapid và Meshy v7, v7.1, v7.5. Dùng `--input` để truyền các tùy chọn riêng của model như độ phân giải, texture, hình học và PBR dưới dạng JSON.

Meshy v7.5 nhận [một ảnh](https://fal.ai/models/meshy/v7.5/image-to-3d/api), [từ một đến bốn ảnh](https://fal.ai/models/meshy/v7.5/multi-image-to-3d/api) chụp cùng một vật thể từ các góc khác nhau hoặc [mô tả bằng chữ](https://fal.ai/models/meshy/v7.5/text-to-3d/api) dài tối đa 800 ký tự. Cả ba preset đều trả về mô hình chính ở định dạng GLB (`model_glb`).

```bash
multix fal 3d --ref ./object.png --model hitem3d/hi3d/v3.0/image-to-3d
multix fal 3d --ref ./object.png --model meshy/v7.5/image-to-3d --input '{"enable_pbr":true}'
multix fal 3d --ref ./front.png --ref ./side.png --model meshy/v7.5/multi-image-to-3d
multix fal 3d "a wooden chest" --model meshy/v7.5/text-to-3d
```

`--estimate` và `--max-cost` tính giá Meshy v7.5 từ `--input` trước khi tải tệp
lên, cho cả `fal 3d` và `fal run` với cùng ID model. Giá niêm yết của fal (kiểm
tra ngày 2026-12-23, giống nhau ở cả ba endpoint):

| Thành phần | Giá |
| --- | --- |
| Model cơ bản, không texture (`should_texture: false`, hoặc `mode: "preview"` với text) | $0.80 |
| Texture: `2k` (mặc định) hoặc `4k` / `8k` | +$0.40 / +$0.60 |
| `geometry_resolution` `2k` hoặc `4k` (Ultra) | +$0.20 |
| `add_low_poly` (không tính phí nếu Meshy không tạo được) | +$0.40 |
| `enable_rigging` (fal yêu cầu kèm `should_remesh: true`) | +$0.20 |
| `enable_animation` (cần `enable_rigging`) | +$0.12 |

```bash
# $0.80 + $0.40 + $0.20 = $1.40
multix fal run meshy/v7.5/image-to-3d --max-cost 1.5 --input '{"image_url":"https://example.com/a.png","should_remesh":true,"texture_resolution":"4k","enable_rigging":true}'
```

Tùy chọn mà endpoint không liệt kê, hoặc `texture_model` khác `meshy-7` (fal không
công bố giá), khiến giá là `unknown`: khi đó `--max-cost` từ chối chạy với
`BUDGET_UNPROVEN` và nêu tên tùy chọn. Các model `fal 3d` khác chưa có giá trước
khi chạy.

Với [`multix generate 3d`](/vi/commands/generate/), chọn `--provider fal` và giữ nguyên ID của model. Dùng `--image` cho từng ảnh và `--output chest.glb` để lưu mô hình chính.

Tham khảo [hướng dẫn tạo 3D qua các provider](/vi/commands/wavespeed/) và cách tiếp tục truy vấn job.
