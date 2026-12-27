---
title: Định tuyến provider
description: So sánh các provider phục vụ được đúng một request media, để chính sách do bạn bật chọn trong số provider bạn duyệt, và chỉ thử provider thứ hai sau một lần từ chối chứng minh rằng chưa mua gì. Có trên CLI, MCP, REST API và dashboard.
---

Nhiều provider phục vụ cùng một model. Định tuyến trả lời hai câu hỏi cho đúng
một request: provider nào phục vụ được, và quy tắc của bạn sẽ chọn provider nào.
Mặc định nó chỉ tư vấn: so sánh route không gửi gì và không tốn tiền.

Một route luôn là cùng phiên bản model ở cùng tier. multix không bao giờ đổi
model, rút ngắn video, giảm độ phân giải, bỏ âm thanh hay dùng provider bạn chưa
duyệt.

## Model portable

| `--model` | Task | Provider | Thiết lập |
|---|---|---|---|
| `seedance-2.5` | video, image-to-video | fal, Atlas Cloud | 4 đến 30 s, 480p đến 4k, bật hoặc tắt âm thanh |
| `kling-v4.5-preview` | video, image-to-video | fal, Atlas Cloud | 3 đến 45 s, 480p hoặc 1080p; không provider nào có công tắc âm thanh |
| `kling-v3-pro`, `kling-v3-standard`, `kling-v3-4k` | video, image-to-video | fal, Atlas Cloud | 3 đến 15 s, bật hoặc tắt âm thanh |
| `tripo-h3.1` | 3d (từ một prompt hoặc một ảnh) | fal, Atlas Cloud, WaveSpeedAI | texture và geometry tiêu chuẩn |

Mỗi route đã được đối chiếu với input schema của chính provider; `verified` ghi
trang nguồn và ngày kiểm tra. multix gửi rõ mọi thiết lập, nên hai provider không
bao giờ áp hai mặc định khác nhau cho một request. Thiết lập mà model không có sẽ
bị từ chối thay vì bị bỏ qua.

Với `kling-v4.5-preview`, lặp lại `--reference-image <url>` cho 1–9 URL HTTPS
công khai theo thứ tự trong `catalog route video` hoặc `generate video --route`.
Qua MCP hoặc REST, dùng `task: "image-to-video"` và mảng `image_urls`.
[Ảnh tham chiếu](/vi/commands/fal/#kling-45-preview) chỉ dùng được trên fal.
Không kết hợp với khung đầu hoặc cuối. Nếu fal không khả dụng, lệnh dừng để
giữ nguyên các ảnh. Route mặc định chọn 5 giây, 1080p và 16:9.

## So sánh route

```bash
multix catalog route                                   # model portable và cam kết của provider
multix catalog route video --model kling-v3-pro --duration 5 --generate-audio
multix catalog route 3d --model tripo-h3.1 --image https://example.com/chair.png \
  --route-providers fal,wavespeed,atlas --budget 0.50 --json
```

Kết quả (`multix.route/v1`) gồm:

- `candidates`: giá của đúng request này kèm nguồn và ngày, giá đó đã được chứng
  minh hay chỉ là ước tính, và những gì các lượt chạy của chính bạn trên route đó
  cho thấy: tỉ lệ thành công, thời gian p50 và p95, chi phí mỗi lần thành công,
  cỡ mẫu và lần chạy gần nhất.
- `excluded`: mọi route còn lại kèm lý do, như thiếu key, file local trong khi
  provider cần URL, giới hạn của server, khu vực mà provider không công bố, hoặc
  tier khác.
- `order` và `selected`: những gì một lượt chạy định tuyến sẽ dùng theo chính
  sách và danh sách provider bạn duyệt. Khi chưa duyệt provider nào, cả hai đều
  rỗng.

Bằng chứng chỉ lấy từ lượt chạy của bạn: CLI đọc lịch sử cục bộ, còn server đọc
ledger của tài khoản trong 90 ngày gần nhất. Route có dưới 5 lượt chạy đã kết
thúc vẫn hiển thị số liệu nhưng không được xếp hạng theo số liệu đó. Giá trị chưa
biết giữ là `null`. Không có gì ở đây đánh giá chất lượng output.

Qua MCP và REST, `reviews: true` thêm điểm review team và public trung bình của
route khi có ít nhất 5 tài khoản đã chấm. Điểm này chỉ để hiển thị, không bao giờ
dùng để xếp hạng. [Báo giá từ bên thứ ba](/vi/commands/catalog/#báo-giá-từ-bên-thứ-ba)
hoàn toàn không được dùng.

## Để chính sách chọn

Thêm `--route <policy>` vào `multix generate` và nêu các provider bạn chấp nhận:

```bash
multix generate video "waves at dusk" --model kling-v3-pro --duration 5 \
  --route price --route-providers fal,atlas --max-cost 1 --dry-run --json
```

| Chính sách | Thứ tự |
|---|---|
| `priority` | Thứ tự trong `--route-providers`. |
| `price` | Giá thấp nhất cho request này. Giá chỉ là ước tính không được xếp hạng, trừ khi bạn truyền `--cost-policy estimate`. |
| `latency` | Thời gian p95 thấp nhất từ lượt chạy của bạn. |
| `reliability` | Tỉ lệ thành công cao nhất từ lượt chạy của bạn. |

Route mà chính sách không xếp hạng được sẽ không bao giờ được chọn, và kế hoạch
ghi rõ lý do. Nếu không có route nào được duyệt đạt yêu cầu, lệnh dừng trước mọi
request.

- `MULTIX_ROUTE_PROVIDERS` đặt danh sách provider mặc định. Biến này được đọc từ
  shell hoặc `~/.multix/.env`, không bao giờ từ `.env` của project.
- `--dry-run` và `--estimate` hiển thị kế hoạch trong `routing` và không gửi gì.
- `--provider`, `<provider>:<model>` hoặc một [preset](/vi/guides/model-presets/)
  luôn được ưu tiên: khi đó lệnh chạy như không có `--route`, và `routing` ghi lý
  do.
- Khi có `--max-cost`, route cần một mức giá đã được chứng minh. Atlas Cloud chỉ
  chốt giá lúc gửi job, nên route của Atlas cần `--cost-policy estimate`.

## Fallback

Fallback mặc định tắt. Mỗi lượt chạy cần đủ ba điều kiện: `--route-fallback`,
một `--max-cost`, và `MULTIX_ROUTE_FALLBACK=true` trong shell hoặc
`~/.multix/.env`.

```bash
MULTIX_ROUTE_FALLBACK=true multix generate 3d "a wooden chest" --model tripo-h3.1 \
  --route priority --route-providers wavespeed,fal --route-fallback --max-cost 0.60
```

Route tiếp theo chỉ được thử khi chứng minh được lần thử trước chưa mua gì:

| Điều đã xảy ra | Thử route tiếp theo |
|---|---|
| Chưa submit gì (thiếu key hoặc key sai, hoặc chỉ có các lần đọc miễn phí như danh sách model không trả lời) | có |
| Provider từ chối lúc gửi với mã trạng thái từ chối có trong tài liệu (quota, rate limit, không có model, input bị từ chối) | có |
| Prompt bị từ chối vì lý do an toàn | không |
| Timeout, mất kết nối, hoặc HTTP 5xx lúc gửi | không: job có thể đã tồn tại |
| Job đã được nhận rồi mới lỗi, hoặc poll bị lỗi | không |
| Lượt chạy đã bị tính phí, hoặc chưa rõ có tính phí không | không |
| Bạn hủy, hoặc ngân sách từ chối lượt chạy | không |

- `--max-cost` áp cho tổng mọi lần thử. Chi phí của mỗi lần thử được trừ đi trước
  khi lần tiếp theo được bắt đầu.
- Mặc định tối đa 2 lần thử; `--route-attempts` cho phép tới 3. Mỗi route chỉ
  được thử một lần.
- Mỗi lần thử có receipt chi phí và mục lịch sử riêng. `routing.outcome` liệt kê
  từng lần thử, kết luận về nó, tổng chi phí đã cam kết và lý do dừng.
- Khi lượt chạy dừng mà không có câu trả lời rõ ràng, hãy kiểm tra trang job của
  provider trước khi chạy lại.

Không kết hợp được `--route-fallback` với `--async`: chỉ lần thử đã kết thúc mới
chứng minh được chi phí của nó.

## Cam kết của provider

Quy tắc fallback dựa trên tài liệu của từng provider (kiểm tra ngày 2026-12-23).
`multix catalog route --json` trả về cùng bảng này kèm nguồn.

| | fal | Atlas Cloud | WaveSpeedAI |
|---|---|---|---|
| Khóa giúp gửi lại an toàn (idempotency) | không có trong tài liệu | không có trong tài liệu | không có trong tài liệu |
| Trạng thái | theo request id | theo prediction id | theo prediction id; liệt kê được các prediction gần đây |
| Hủy | request đang xếp hàng bị xóa; request đang chạy vẫn có thể hoàn tất | không có trong tài liệu | có thể; tài liệu không nói việc tính phí sau khi hủy |
| Tính phí khi lỗi | HTTP 5xx không bao giờ bị tính phí; HTTP 422 ở bước kết quả có thể bị | không tính phí, số tiền giữ chỗ được trả lại | tự động hoàn tiền |
| Mã trạng thái lúc gửi nghĩa là chưa nhận gì | 400, 401, 403, 404, 422, 429 | 400, 401, 402, 403, 404, 429, 451 | 400, 401, 403, 404, 429 |
| Gửi mà không có câu trả lời rõ ràng | có thể đã xếp hàng; fal tự thử lại request trong hàng đợi | có thể đã được nhận; gửi lại mù có thể bị tính phí hai lần | có thể đã tạo và tính phí một task |

Không provider nào có khóa idempotency trong tài liệu, nên multix không bao giờ
gửi lại một request chưa rõ kết quả.

## Trên server

| Nơi dùng | So sánh | Chạy |
|---|---|---|
| MCP | `multix_route` | `multix_route_run` |
| [REST](/vi/guides/rest-api/) | `GET /api/v1/routes`, `POST /api/v1/routes/plan` | `POST /api/v1/routes/run` |
| Dashboard | tab **Chọn nhà cung cấp** trong `/dashboard` | |

```json
{
  "task": "video",
  "model": "kling-v3-pro",
  "prompt": "waves at dusk",
  "duration_s": 5,
  "audio": true,
  "policy": "price",
  "providers": ["fal", "atlas"],
  "max_cost_usd": 1
}
```

- Key bạn đã lưu và giới hạn của operator (độ dài video, độ phân giải, model
  video được phép) quyết định route nào đạt yêu cầu. Giới hạn áp cho đúng model
  sẽ chạy.
- Một lượt chạy định tuyến là job bình thường: cùng ngân sách, khoản giữ chỗ,
  giới hạn job, nơi lưu output và [bản ghi sử dụng](/vi/guides/usage-and-budgets/)
  như `multix_run`. Mọi lần thử dùng chung `trace_id`; tìm mã này trong tab
  **Lượt chạy** để xem chúng cùng nhau.
- `MULTIX_MCP_UNCAPPED_SPEND` vẫn áp dụng. Với `budget` (mặc định), lượt chạy cần
  `max_cost_usd` và một mức giá đã được chứng minh, nên route của Atlas Cloud
  được hiển thị nhưng không được chạy. Với `deny`, không route nào đạt yêu cầu.
- API key cần scope `jobs`. Bằng chứng từ các lượt chạy trước chỉ có khi key cũng
  có scope `usage`.
- Fallback chỉ diễn ra trong lúc lệnh gọi đang chờ (`wait_seconds`). Nếu job vẫn
  chạy khi lệnh gọi trả về, không có gì tự khởi chạy lần thử khác sau đó.
- Một bước của [workflow phiên bản 2](/vi/guides/workflows/#để-một-bước-tự-chọn-provider)
  có thể nêu một route. Nó chỉ chọn trong số provider có trong workflow bạn đã cấp
  quyền, trong giới hạn chi phí của workflow. Các bước khác luôn chạy đúng lệnh.

### Bật fallback trên server

Operator giữ `MULTIX_ROUTE_FALLBACK` là `false` cho đến khi đã thử:

1. So sánh route và chạy vài request không có `fallback`. Kiểm tra trong trang sử
   dụng và ngân sách rằng chi phí lượt chạy của từng provider khớp với hóa đơn.
2. Đặt `MULTIX_ROUTE_FALLBACK=true` trên một server staging hoặc canary có usage
   ledger (fallback bắt buộc phải có). Dùng tài khoản có ngân sách chặn nhỏ.
3. Gửi một request với `fallback: true`, `max_cost_usd` thấp và một key sai cho
   provider đầu tiên. `routing.attempts` phải cho thấy một lần thử bị từ chối với
   receipt $0 và một lần thử trên provider thứ hai.
4. So sánh tỉ lệ thành công, thời gian p95 và chi phí mỗi lần thành công của các
   route, kèm cỡ mẫu, và đối chiếu hóa đơn của provider với ledger. Sau đó mới
   bật trên production.

Để quay lui, đặt biến về `false` rồi khởi động lại hoặc triển khai lại. Khi đó
request có `fallback: true` bị từ chối trước khi chạy bất cứ gì; mọi request khác
hoạt động như trước, và không có dữ liệu đã lưu nào thay đổi.
