---
title: Lệnh IteraCompute
description: Tạo và chỉnh sửa ảnh qua cổng API trả theo lượng dùng IteraCompute (GPT-Image, Gemini Nano Banana, Qwen Image, MiniMax H3) bằng một khóa, kèm báo giá USD trước khi chạy và danh sách model trực tiếp.
---

Các lệnh IteraCompute gọi API [IteraCompute](https://iteracompute.com)
(`https://api.iteracompute.com/v1`) và cần `ITERACOMPUTE_API_KEY`, tạo trong
[bảng điều khiển IteraCompute](https://iteracompute.com/console/api-keys). Một
khóa và một số dư USD dùng chung cho tạo ảnh và chỉnh sửa ảnh trên nhiều họ
model.

IteraCompute là cổng API đa model trả theo lượng dùng, không phải nhà phát triển
model. Xem [danh mục model IteraCompute](https://iteracompute.com/models/) và
[đặc tả OpenAPI](https://iteracompute.com/openapi.json) để biết danh sách model
và giá hiện tại.

## Biến môi trường

| Biến | Mục đích |
| --- | --- |
| `ITERACOMPUTE_API_KEY` | Khóa API (bắt buộc cho `image`, `edit`, `estimate`, và bước ước tính trực tiếp của `--estimate` / `--max-cost`). |
| `ITERACOMPUTE_IMAGE_MODEL` | Model mặc định cho `iteracompute image` và `edit` (mặc định `openai/gpt-image-2.6-sunburst`). |
| `ITERACOMPUTE_BASE_URL` | Ghi đè gốc API cho mock hoặc proxy; xem [Ghi đè base URL và độ tin cậy](/vi/reference/environment/#ghi-đè-base-url-và-độ-tin-cậy). |

## Khám phá model và ước tính chi phí

```bash
multix iteracompute models                                           # các model ảnh trực tiếp (không cần khóa)
multix iteracompute models --all                                     # toàn bộ danh mục trực tiếp (không cần khóa)
multix iteracompute estimate -m openai/gpt-image-2.6-sunburst --prompt "a blue ceramic cup" --size 1024x1024 --quality medium -n 2
multix iteracompute estimate -m gemini/gemini-nano-banana-2.1 --prompt "isometric greenhouse" -n 2
```

- `models` gọi `GET /v1/models` không cần khóa và mặc định lọc các model hỗ trợ
  ảnh (`--all` liệt kê toàn bộ danh mục).
- `estimate` gọi `POST /v1/images/price-estimate` và in tổng báo giá USD cho
  toàn bộ số ảnh yêu cầu (`-n`) mà không tạo ảnh hay tính phí. Với các model
  OpenAI GPT-Image 2.6, API trả về mức tạm giữ số dư tổng (`reservation_cost_usd`
  / `reservation_cost_micros`); với Gemini, API trả về mức trần tối đa của yêu
  cầu (`maximum_cost_usd` / `maximum_cost_micros`).

## Tạo ảnh (`iteracompute image`)

```bash
multix iteracompute image "a ceramic teapot on linen, studio light" \
  -m openai/gpt-image-2.6-sunburst --size 1024x1024 --quality medium -n 1

multix iteracompute image "isometric terracotta courtyard" \
  -m minimax/MiniMax-H3-Image --aspect-ratio 16:9 --area 2K

multix iteracompute image "minimalist poster, crisp typography" \
  -m qwen/qwen-image-3.0-pro --seed 42 --format png
```

Các model ảnh đã xác minh (`GET /v1/models`, kiểm tra ngày 2026-12-16):

- `openai/gpt-image-2.6-sunburst` (mặc định; `generations` và `edits`)
- `openai/gpt-image-2.6-flare` (`generations` và `edits`)
- `gemini/gemini-nano-banana-2.1` (`generations`)
- `qwen/qwen-image-3.0-pro` (`generations` và `edits`)
- `minimax/MiniMax-H3-Image` (`generations` và `edits`)
- `minimax/MiniMax-H3-Image-Highspeed` (`generations` và `edits`)

### Các biến thể GPT-Image 2.6 (`sunburst` và `flare`)

`openai/gpt-image-2.6-sunburst` và `openai/gpt-image-2.6-flare` đều là các model
tạo và chỉnh sửa ảnh thuộc dòng **GPT-Image 2.6** chính hãng của OpenAI (không
phải bản fork riêng của IteraCompute), được IteraCompute định tuyến qua các kênh
cung ứng chính thức / đám mây ủy quyền (`openai`, `azure`, `aws-bedrock`) dưới
mã có tiền tố nhà cung cấp:

- **`openai/gpt-image-2.6-sunburst`** (mặc định): biến thể GPT-Image 2.6 ưu tiên
  độ chi tiết và độ chính xác cho bố cục phức tạp, hình có nhiều chữ, bám sát
  prompt hơn và giữ nhất quán cấu trúc qua nhiều bước chỉnh sửa
  ([trang model IteraCompute](https://iteracompute.com/models/gpt-image-2-6-sunburst/)).
- **`openai/gpt-image-2.6-flare`**: biến thể GPT-Image 2.6 tối ưu tốc độ cho
  phác thảo tương tác và quy trình tạo ảnh khối lượng lớn
  ([trang model IteraCompute](https://iteracompute.com/models/gpt-image-2-6-flare/)).

Cả hai dùng chung biểu giá token tiêu chuẩn của OpenAI ($5/1M token văn bản đầu
vào, $8/1M token ảnh đầu vào, $30/1M token ảnh đầu ra; đã xác minh trên
`GET /v1/models`), hỗ trợ 1–4 ảnh mỗi yêu cầu (`b64_json`, không stream) và các
mức chất lượng `auto`, `low`, `medium`, `high`, `xhigh`, `max`.

## Chỉnh sửa ảnh (`iteracompute edit` / `i2i`)

```bash
multix iteracompute edit "replace the background with a sunlit studio" \
  --image ./photo.png -m openai/gpt-image-2.6-sunburst --size 1024x1024

multix iteracompute edit "remove the cup on the table" \
  --image ./scene.png --mask ./mask.png -m openai/gpt-image-2.6-flare
```

- Bí danh: `multix iteracompute i2i`.
- `--image` có thể lặp lại và nhận đường dẫn tệp cục bộ hoặc URL `https://`
  (kiểm tra an toàn URL trên mọi bước chuyển hướng, giới hạn bởi
  `MULTIX_MAX_DOWNLOAD_MB` và ngưỡng tải lên 50 MB, rồi gửi dạng
  `multipart/form-data` tới `POST /v1/images/edits`).
- `--mask` tùy chọn tải lên tệp mặt nạ PNG hoặc URL `https://`.

## Tùy chọn và trường mở rộng

- `--format png|jpeg|webp` đặt `output_format` của provider và giữ nguyên định
  dạng đó; khi bỏ qua, multix chuyển ảnh lưu ra sang WebP trừ khi có `--no-webp`
  hoặc `--image-format original`.
- `--response-format b64_json|url` yêu cầu trả về base64 hoặc URL tải tạm từ
  API; multix tải luồng các URL với giới hạn `MULTIX_MAX_DOWNLOAD_MB`, kiểm tra
  an toàn URL và xác thực magic bytes của ảnh trước khi lưu.
- `--background auto|opaque|transparent` (các model GPT-Image) và `--seed <n>`
  (các model Qwen Image) ánh xạ trực tiếp sang schema yêu cầu của IteraCompute.
- `--param key=value` (lặp lại được, khóa có dấu chấm được lồng, giá trị JSON
  được phân tích) chuyển tiếp các trường riêng của model. Các khóa ảnh hưởng giá
  (`model`, `prompt`, `n`, `size`, `quality`, `area`, `aspect_ratio`,
  `operation`) bị từ chối trong `--param` để bước ước tính chi phí khớp với yêu
  cầu thật.

## Tệp đầu ra

- Tệp được lưu thành `iteracompute-image-<stamp>.<ext>` hoặc
  `iteracompute-edit-<stamp>.<ext>` trong `MULTIX_OUTPUT_DIR` (`./multix-output`
  mặc định), và `--output <path>` nhận bản sao của ảnh đầu tiên sau khi hoàn
  tất chuyển WebP (hoặc giữ định dạng gốc nếu tắt WebP).

## Ước tính chi phí trước khi chạy và `--max-cost`

```bash
multix iteracompute image "a fox in snow" --size 1024x1024 --quality medium --estimate
multix iteracompute image "a fox in snow" --size 1024x1024 --max-cost 5.00 --cost-policy estimate
```

- Khi bật `--estimate` hoặc `--max-cost`, multix gọi
  `POST /v1/images/price-estimate` của IteraCompute trước khi chạy `image` hoặc
  `edit`.
- Endpoint trả về **tổng** chi phí cho toàn bộ `-n` ảnh trong yêu cầu (xem
  [tài liệu thanh toán ảnh của IteraCompute](https://iteracompute.com/docs)).
  Nếu phản hồi trả về `n` không khớp, multix chủ động báo `unknown` để
  `--max-cost` không bao giờ tính thiếu.
- Báo giá được gắn `upper_bound: "estimated"` vì model tính theo token quyết
  toán theo lượng token thực tế từ nhà cung cấp: dùng `--cost-policy estimate`
  cùng `--max-cost` khi bạn muốn áp trần theo báo giá đó.
- Khi thiếu `ITERACOMPUTE_API_KEY`, khi chạy `--dry-run`, hoặc khi gọi ước tính
  bị lỗi, multix báo `status: "unknown"` (không bao giờ báo `$0`) và chặn an
  toàn khi có `--max-cost`.
- Lệnh `edit` luôn được định giá `status: "unknown"`. Endpoint ước tính không
  nhận ảnh nguồn hay mask, nên báo giá bỏ qua token ảnh đầu vào mà các model như
  GPT-Image 2.6 và MiniMax H3 tính phí. multix ghi báo giá đó trong `detail` của
  ước tính như mức tối thiểu, và `--max-cost` từ chối lệnh edit.
