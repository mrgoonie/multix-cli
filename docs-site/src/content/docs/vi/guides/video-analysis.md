---
title: Phân tích video và tái sử dụng
description: Cho Gemini chấm video đã tạo theo từng đoạn thời gian, lưu kết quả cùng prompt và model, rồi tìm lại đoạn dùng được để cắt ra (multix video, MCP multix_library, REST /api/v1/library/segments).
---

Một clip do AI tạo thường chỉ hỏng vài cảnh: vật thể nhảy vị trí, bàn tay biến
dạng, mặt ra khỏi khung. `multix video analyze` cho một model Gemini xem video
và chia thành các đoạn thời gian. Mỗi đoạn có mô tả, kết luận và lỗi, để những
đoạn tốt vẫn dùng được.

| Kết luận | Ý nghĩa |
|---|---|
| `pass` | Dùng ngay |
| `minor` | Dùng được sau khi cắt tỉa, hoặc có lỗi nhỏ |
| `fail` | Không dùng |

Đây là ý kiến của model và có thể sai theo cả hai chiều. Hãy xem lại đoạn đó
trước khi tin.

## Phân tích một video

Cần `GEMINI_API_KEY`. Mỗi video là một request tính phí.

```bash
multix video analyze shot.mp4
multix video analyze shot.mp4 --prompt-file shot.txt \
  --gen-provider kling --gen-model kling-4.5 --param resolution=480p
```

Kết quả được in ra và ghi vào `shot.mp4.analysis.json` cạnh video. Lệnh dùng
được với mọi video, kể cả video tạo ngoài multix. Với video do multix tạo trên
máy này, prompt, provider, model và thiết lập được lấy từ `multix history`;
`--prompt`, `--gen-provider`, `--gen-model`, `--param` và `--job-id` đặt hoặc
thay thế chúng.

| Tùy chọn | Mặc định | |
|---|---|---|
| `--model` | `gemini-helium` | Model Gemini dùng để phân tích |
| `--fps` | `12` | Số khung hình mỗi giây model xem, tối đa 24. Cao hơn bắt được lỗi ngắn hơn và tốn hơn |
| `--language` | `English` | Ngôn ngữ của mô tả và ghi chú (ví dụ `Vietnamese`) |
| `--save` | tắt | Đồng thời tải video lên và lưu phân tích vào thư viện media |

`--dry-run` cho xem request mà không gửi.

### Sau mỗi lần tạo video

Đặt `MULTIX_ANALYZE_VIDEOS=1` trong shell hoặc `~/.multix/.env` (không bao giờ
đọc từ `.env` của project vì nó tiêu tiền) để phân tích mọi video mà lệnh
multix trên máy này tạo ra, ngay sau khi tạo. `MULTIX_ANALYZE_MODEL` đổi model.
Khi đã bật `multix library sync on`, video và
bản phân tích cũng được đưa vào thư viện media. Phân tích là một request tính phí
riêng, không nằm trong biên nhận chi phí của lần chạy, nên khi có `--max-cost`
thì không phân tích gì. Phân tích lỗi chỉ cảnh báo: video và kết quả của lệnh không đổi. Tính năng cần
lịch sử chạy nên không làm gì khi `MULTIX_HISTORY=0`. Job chạy trên multix
server không tự được phân tích.

## Tìm lại một đoạn

Trong thư mục chứa video đã phân tích, không cần server và không gửi gì đi:

```bash
multix video search door --local ./renders --verdict pass,minor --min-seconds 2
```

Trong [thư viện media](/vi/guides/media-library/), cần
[output storage](/vi/guides/rest-api/) và `MULTIX_API_KEY` có scope
`library:read`, `library:write`:

```bash
multix video analyze shot.mp4 --save --project film-ep4
multix video save renders/shot.mp4.analysis.json   # lưu sau, không phân tích lại
multix video search door --verdict pass --project film-ep4
multix video show med_0123456789abcdef0123456789abcdef
```

Mọi từ tìm kiếm phải có trong mô tả đoạn, lỗi, tên tệp hoặc prompt; không phân
biệt dấu. Sau đó tải tệp (`multix library download <id>`) và cắt đoạn:

```bash
ffmpeg -i shot.mp4 -ss 2.5 -to 4.5 -c:v libx264 -c:a aac cut.mp4
```

Thư viện giữ một bản phân tích cho mỗi phiên bản tệp: phân tích lại sẽ thay
thế. Prompt được lưu kèm, đã bỏ phần query của mọi link bên trong. Tệp trong
thùng rác không xuất hiện khi tìm, và xóa hẳn tệp sẽ xóa cả phân tích.

## MCP và REST

| | MCP | REST |
|---|---|---|
| Tìm đoạn | `multix_library` `segments` (`q`, `verdict`, `min_seconds`, `provider`, `model`, `project`, `id`) | `GET /api/v1/library/segments` |
| Đọc một phân tích | `multix_library` `analysis` (`id`, `version`) | `GET /api/v1/library/assets/{id}/analysis` |
| Lưu một phân tích | `multix_library_manage` `save_analysis` (`id`, `analysis`) | `PUT /api/v1/library/assets/{id}/analysis` |

Agent đã phân tích video bằng cách khác có thể lưu bằng `save_analysis`; cấu
trúc nằm ở `/api/v1/openapi.json`.

## Thư viện lưu bản phân tích ở đâu?

Khi có binding `MULTIX_VIDEO_QA`, Cloudflare Worker dùng D1 để lưu và đọc
bản phân tích, đồng thời tìm từng đoạn video. Khi không có binding này, thư viện
dùng SQLite, kể cả trên server Node tự triển khai. Lệnh CLI, công cụ MCP và
endpoint REST đều giữ nguyên. Video vẫn nằm trong bucket R2 hoặc bucket tương
thích S3 của bạn.

Mỗi tài khoản có một Durable Object quản lý thư viện. Thành phần này quyết định
tệp nào được hiển thị và giữ một bản sao của mỗi kết quả phân tích để
[sao lưu](/vi/guides/library-backups/) hoặc đồng bộ lại khi gặp lỗi. Khi bạn
truy cập các bản phân tích cũ hoặc vừa khôi phục, thư viện chép chúng vào D1
mà không cần gọi lại Gemini. Bật D1 cũng không tự động phân tích video của
các job trên server.

Nếu thư viện báo `unavailable`, hãy thử lại sau. Nếu Gemini đã phân tích xong
nhưng `--save` gặp lỗi, chạy `multix video save shot.mp4.analysis.json` để tải
lại kết quả mà không phải trả phí phân tích lần nữa.

### Cấu hình Cloudflare Worker

1. Tạo cơ sở dữ liệu D1 trong tài khoản Cloudflare của bạn. Trong
   `worker/wrangler.jsonc`, điền `database_name` và `database_id` của cơ sở dữ liệu
   đó vào binding `MULTIX_VIDEO_QA`.
2. Trước khi triển khai Worker, kiểm tra đúng cơ sở dữ liệu và ghi lại
   [bookmark của D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/).
   Từ thư mục `worker/`, chạy `npx wrangler d1 migrations apply MULTIX_VIDEO_QA --remote`
   để áp dụng các migration còn thiếu trong `worker/migrations/*.sql`.
3. Sau khi triển khai, mở phiên khác trên cùng server và tài khoản, đọc một
   bản phân tích đã lưu rồi tìm lại một đoạn trong đó.

Để quay lại SQLite, gỡ binding rồi triển khai lại phiên bản Worker này.
Khi bật lại D1, kết nối đúng cơ sở dữ liệu cũ. Thư viện sẽ đồng bộ những
thay đổi đã xếp hàng trong thời gian dùng SQLite. Đừng dùng Time Travel hoặc
thay bằng cơ sở dữ liệu trống để quay lui. Thư viện chỉ nhập dữ liệu cũ một
lần nên việc khôi phục riêng D1 có thể làm mất bản phân tích mới hoặc đưa
bản đã xóa trở lại.
