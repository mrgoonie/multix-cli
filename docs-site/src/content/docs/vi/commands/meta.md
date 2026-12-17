---
title: Lệnh Meta
description: Tạo và chỉnh sửa ảnh với Muse Image 2, tạo video có âm thanh với Muse Video 2, chuyển giọng nói thành văn bản với Muse Voice Transcribe và phân đoạn ảnh hoặc video với Segment Anything Model 3.1 qua Meta Model API bằng một khóa, kèm ước tính chi phí trước khi chạy và danh sách model trực tiếp.
---

Các lệnh Meta gọi [Meta Model API](https://dev.meta.ai/docs)
(`https://api.meta.ai/v1`) và cần `META_API_KEY`, tạo tại
[dev.meta.ai](https://dev.meta.ai/). Tài liệu của Meta gọi khóa này là
`MODEL_API_KEY`; multix cố ý chỉ đọc `META_API_KEY`, vì một tên chung chung như
vậy có thể đang chứa khóa của dịch vụ khác và khiến khóa đó bị gửi tới Meta.

Ở đây Meta chính là nhà phát triển model, không phải bên bán lại. Một khóa dùng
được cho Muse Image, Muse Video, Muse Voice Transcribe và Segment Anything Model
(SAM). Xem [giá và giới hạn tần suất](https://dev.meta.ai/docs/pricing-rate-limits)
của Meta để biết giá hiện hành.

## Biến môi trường

| Biến | Mục đích |
| --- | --- |
| `META_API_KEY` | API key (bắt buộc cho mọi lệnh, kể cả `meta models`). |
| `META_IMAGE_MODEL` | Model mặc định cho `meta image` và `meta edit` (mặc định `muse-image-2.0`; có thêm `muse-image-1.0`). |
| `META_VIDEO_MODEL` | Model mặc định cho `meta video` (mặc định `muse-video-2.0`). |
| `META_BASE_URL` | Ghi đè API root cho mock hoặc proxy; xem [Ghi đè base URL và độ tin cậy](/vi/reference/environment/#ghi-đè-base-url-và-độ-tin-cậy). |

## Model và giá

Giá niêm yết trả theo lượng dùng mà multix ghi nhận (kiểm tra ngày 2026-12-17):

| Model | Lệnh | Giá |
| --- | --- | --- |
| `muse-image-2.0` (mặc định), `muse-image-1.0` | `meta image`, `meta edit` | $0.01 mỗi ảnh trả về |
| `muse-video-2.0` | `meta video` | $0.08 mỗi giây video tạo ra, cộng $0.08 mỗi giây video đầu vào |
| `muse-voice-transcribe-1.0` | `meta transcribe` | $0.18 mỗi giờ âm thanh |
| `sam-3.1` | `meta segment` | $2.50 mỗi 1.000 ảnh; $0.20 mỗi 1.000 khung hình video, tối thiểu 50 khung hình mỗi request video |

Theo Meta, Muse Video 2 không dùng được qua API từ Illinois hoặc Texas, và
không thuộc chế độ không lưu dữ liệu (zero data retention).

## Liệt kê model (`meta models`)

```bash
multix meta models          # các model media mà key này gọi được
multix meta models --all    # thêm cả model văn bản (Muse Wonder, Spark, Ember)
```

`meta models` đọc danh sách `GET /v1/models` theo key và in từng id kèm các task
mà multix chạy nó. Danh sách này cũng được dùng cho
`multix models --task <task> --live`: nó được cache theo từng key (tên file cache
chứa một đoạn hash ngắn của key, không bao giờ chứa key), và mỗi model Muse Image,
Muse Video, Muse Voice Transcribe hoặc SAM trong đó được hiển thị kèm lệnh
`multix meta` chạy nó, nên phiên bản mới xuất hiện mà không cần bản phát hành
multix mới. SAM được liệt kê trong task `analysis`. Không có `META_API_KEY` thì
nguồn Meta là `unavailable`.

## Tạo ảnh (`meta image`)

```bash
multix meta image "a lighthouse at dusk, film grain" --size 1280x720
multix meta image "four sticker designs of a fox" -n 4 --format png
multix meta image "a quick concept sketch" -m muse-image-1.0 --reasoning low
```

- `-n, --count` đặt 1-10 ảnh ($0.01 mỗi ảnh).
- `--size WIDTHxHEIGHT` (ví dụ `1280x720` hoặc `1024x1536`) hoặc `auto`.
  `muse-image-2.0` trả về đúng kích thước yêu cầu, với tỉ lệ khung từ 1:4 đến
  4:1 và tối đa khoảng 4,6 MP.
- `--reasoning low|high` đặt `reasoning_strength` (`low` nhanh và rẻ hơn);
  `--moderation auto|low` áp dụng cho model có bật tùy chọn này.
- `--format png|jpeg|webp` đặt `output_format` của Meta (mặc định của Meta là
  `webp`) và giữ nguyên định dạng đó. Khi không có cờ này, multix chuyển ảnh đã
  lưu sang WebP, trừ khi truyền `--no-webp` hoặc `--image-format original`.
- Khi không có `--format`, một `--output` có đuôi `.png`, `.jpg`/`.jpeg` hoặc
  `.webp` sẽ yêu cầu Meta trả về đúng định dạng đó và giữ nguyên. Nếu dữ liệu
  trả về là loại khác, file được lưu với đuôi đúng theo loại thật của nó.

## Chỉnh sửa ảnh (`meta edit` / `i2i`)

```bash
multix meta edit "put @Image1 on the table in @Image2" \
  --image ./mug.png --image ./kitchen.jpg

multix meta edit "turn this into a watercolor" --image https://example.com/photo.jpg
```

- `--image` là bắt buộc và lặp lại được (1-10): file JPEG, PNG, GIF hoặc WebP
  cục bộ, hoặc URL `https://` công khai. Gọi các ảnh đầu vào trong prompt là
  `@Image1`, `@Image2`, v.v.
- Nhận cùng các tùy chọn như `meta image`.

## Tạo video (`meta video`)

```bash
multix meta video 'A barista says "Your flat white is ready" and slides the cup forward' \
  --duration 8 --ratio 9:16

multix meta video "@Image1 walks along the beach at sunset" --ref-image ./character.png

multix meta video "continue the shot as the camera pulls back" \
  --previous-video video_abc123 --async
```

- Muse Video 2 tạo clip 4-30 giây, 720p, có âm thanh. Lời thoại đặt trong dấu
  ngoặc kép ở prompt sẽ được nói thành tiếng. `--duration` nhận số giây nguyên
  từ 4 đến 30, hoặc `auto` (mặc định 10).
- `--ratio` là một trong `16:9`, `4:3`, `1:1`, `3:4`, `9:16`, `21:9` hoặc `auto`
  (mặc định `16:9`). `--resolution` chỉ nhận `720p`.
- Media tham chiếu được gọi trong prompt là `@Image1`, `@Video1`, `@Audio1`:
  `--ref-image` (tối đa 20), `--ref-video` (tối đa 5; file MP4 hoặc MOV, URL
  công khai, hoặc id của job `video_…` đã hoàn tất) và `--ref-audio` (tối đa 5;
  MP3, WAV, OGG, FLAC hoặc M4A). Tất cả đều lặp lại được.
- `--previous-video` nối tiếp một clip từ khung hình cuối của nó (file, URL hoặc
  id `video_…`).
- Video đầu vào (`--ref-video`, `--previous-video`) bị tính $0.08 mỗi giây theo
  độ dài của chính nó, cộng thêm vào số giây được tạo.
- Job chạy bất đồng bộ. multix chờ (`--wait-timeout`, mặc định 20 phút) rồi tải
  MP4 về `meta-video-<id>-<stamp>.mp4` trong thư mục đầu ra, hoặc về `--output`
  (file hoặc thư mục). `--no-download` in URL nội dung thay vì tải; muốn tải URL
  đó cần bearer key.

## Tiếp tục video (`meta status`)

```bash
multix meta video "a paper boat in the rain" --async   # in id video
multix meta status video_abc123                        # trạng thái hiện tại
multix meta status video_abc123 --wait                 # chờ rồi tải về
```

`meta status` nhận `--wait`, `--wait-timeout`, `--output` và `--no-download`.
Job thất bại báo mã lỗi và thông điệp của Meta, và cho biết khi Meta đánh dấu có
thể thử lại.

## Chuyển giọng nói thành văn bản (`meta transcribe`)

```bash
multix meta transcribe --input ./interview.mp3
multix meta transcribe --input ./meeting.m4a --mode DIARIZATION --turns
multix meta transcribe --input ./call.wav --keyword multix --language English
```

- `--input` nhận file âm thanh hoặc URL `http(s)` công khai. File WAV PCM mono
  16-bit ở 16 hoặc 24 kHz và file `.opus` được gửi nguyên trạng; mọi định dạng
  khác được ffmpeg chuyển sang WAV mono 16-bit 24 kHz, nên cần cài ffmpeg cho
  các đầu vào đó.
- Mỗi request nhận tối đa 10 phút và 32 MB âm thanh. Hãy cắt âm thanh dài hơn
  trước.
- `--mode` là `PUSH_TO_TALK` (mặc định, một lượt), `ENDPOINTING` hoặc
  `DIARIZATION` (gắn nhãn người nói). Muse Voice Transcribe hỗ trợ 25 ngôn ngữ.
- `--keyword` (lặp lại được) ưu tiên nhận dạng một thuật ngữ; `--language`
  (lặp lại được) ưu tiên một ngôn ngữ theo tên, ví dụ `English`.
- Bản chép lời được in ra và lưu thành `meta-transcript-<stamp>.txt`; với
  `--turns`, toàn bộ response JSON (lượt nói, thời gian, người nói) được lưu
  thay thế. `--output` đặt đường dẫn.

## Phân đoạn ảnh hoặc video (`meta segment`)

```bash
multix meta segment "yellow school bus" --image ./street.jpg
multix meta segment "dog" --video ./park.mp4 --direction forward --confidence
```

- Prompt là một cụm danh từ ngắn gọi tên một loại đối tượng. SAM 3.1 trả về mọi
  đối tượng khớp dưới dạng hộp và mask.
- Truyền đúng một trong `--image` (JPEG, PNG, WebP hoặc GIF) hoặc `--video`
  (MP4 hoặc MOV, H.264, H.265 hoặc MPEG-4, tối đa khoảng 10 phút), dưới dạng file
  hoặc URL công khai.
- `--mask-encoding lossless|one_bit` (mặc định `lossless`; `one_bit` nhỏ hơn
  vài lần), `--confidence` thêm độ tin cậy 0-1 của model cho mọi hộp và mask, và
  `--direction both|forward|backward` đặt hướng theo dõi trong video.
- Kết quả được ghi dạng JSON (`meta-segment-<stamp>.json`, hoặc `--output`):
  `model`, `prompt`, `kind`, `id`, `usage` và `frames`, mỗi phần tử có
  `frame` và `objects`. Một đối tượng có `id`, `box` (`x1`, `y1`, `x2`, `y2`, và
  `w`, `h` của khung hình nguồn), `confidence` (tùy chọn) và `mask` (`height`,
  `width`, `encoding`, `data`). Dòng đầu ra multix không phân tích được sẽ được
  giữ nguyên trong `parse_errors`, nên kết quả đã trả phí không bị mất.
- Mask giữ nguyên mã hóa base85 của Meta. Giải mã bằng `decodeMaskToRaster` của
  package `@meta-sam/parser` do Meta cung cấp.

## Ước tính chi phí và `--max-cost`

```bash
multix meta video "a fox in snow" --duration 12 --estimate
multix meta image "a fox in snow" -n 4 --max-cost 0.05
```

- `meta image` và `meta edit` được tính $0.01 mỗi ảnh, là mức trần đã chứng minh.
- `meta video` được tính theo `--duration` (10 giây khi không đặt). Với
  `--duration auto`, hoặc khi có video đầu vào mà độ dài không được đọc trước khi
  chạy, mức cao là ước tính, nên `--max-cost` cần `--cost-policy estimate`.
- `meta transcribe` được tính theo độ dài file đầu vào cục bộ; URL không được đo,
  nên giá là `unknown`.
- `meta segment --image` là $0.0025 mỗi request. Phân đoạn video tính phí theo
  khung hình, multix không đếm trước khi chạy, nên giá là `unknown` và
  `--max-cost` từ chối lần chạy đó.
- Giá chưa biết không bao giờ được báo là `$0`.
