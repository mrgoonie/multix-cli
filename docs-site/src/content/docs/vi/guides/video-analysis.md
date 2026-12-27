---
title: Phân tích video và tái sử dụng
description: Mô tả cảnh bằng Gemini Helium, kiểm tra hành động bằng Gemini Decision 2 và chọn đoạn dùng được qua CLI, multix_video_qa và REST.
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

## Chấm điểm, so sánh và cắt cảnh

Dùng `video analyze` ở phần sau để đọc mô tả cảnh và thông tin lúc tạo video. Để chấm riêng từng đoạn bằng Gemini Decision 2, cần `GEMINI_API_KEY` và ffprobe. Muốn kiểm tra kỹ vùng nghi lỗi, cài thêm ffmpeg. Xem chi phí dự kiến trước khi chạy.

```bash
multix video judge take.mp4 --preset action --adaptive --estimate
multix video judge take.mp4 --preset action --adaptive --detail standard \
  --prompt "Người giao hàng đến công viên" --action "đặt túi lên ghế đá" \
  --reference courier.png --storyboard board.pdf --max-cost 0.06
multix video qa-history take.mp4 --detail full --limit 2
multix video search --verified --action "đặt túi lên ghế đá" --local .
multix video rank . --preset action --top 3 --min-seconds 1
multix video salvage take.mp4 --handle-frames 2 --planner
```

Mức trần trong ví dụ đủ cho hai lượt gọi theo giá niêm yết. Lượt đầu chấm toàn bộ các đoạn. `video defects` tương đương `video judge --adaptive`. Lệnh có thể gọi thêm **một lần** với tối đa 96 ảnh JPEG lấy từ tối đa tám đoạn nghi lỗi, tổng cộng không quá 30 giây. FFmpeg lấy tối đa 12 khung hình mỗi giây và chia mỗi đoạn thành tối đa bốn phần theo thời điểm khung hình thực tế. Đọc `sample_times_s` trước khi cắt vì lỗi có thể xuất hiện giữa hai mẫu.

- `--window-seconds` mặc định là 2 giây, cho phép 0,25–30 giây và tối đa 32 đoạn. Nếu video dài hơn, tăng khoảng thời gian hoặc chia video. `--resolution` nhận `low`, `medium` (mặc định) hoặc `high`.
- Chọn `--preset cinematic` (mặc định), `anime`, `dialogue`, `action` hoặc `product`. Các tiêu chí gồm hình thể, nhận dạng, vật lý, chuyển động, tính liên tục, bố cục, độ ổn định qua từng khung hình, máy quay, khả năng dựng và phong cách. Có âm thanh thì kiểm tra tiếng. Có mô tả ý đồ thì kiểm tra mức độ bám sát. Dùng ảnh tham chiếu và storyboard để đối chiếu tạo hình.
- Bổ sung tối đa tám [câu hỏi Decisions](/vi/commands/gemini/#đánh-giá-bằng-câu-hỏi-có-cấu-trúc) bằng `--rubric checks.json` trên máy hoặc `--rubric-json` trực tiếp. Khi đó có thể đặt tên preset theo dự án. Dùng mã riêng và tối đa mười mức điểm hoặc lựa chọn mỗi câu. Danh sách nhãn lựa chọn dài tối đa 128 byte JSON và không chứa liên kết. Câu hỏi có/không theo hướng tích cực và thang điểm thứ tự góp vào điểm chung. Câu phân loại chỉ lưu xác suất.
- Chế độ mặc định `compact` trả quyết định, lỗi và điểm từng đoạn. `standard` thêm mốc khung hình, điểm và độ tin cậy từng tiêu chí. `full` có cả xác suất, SHA-256 của video và phiên bản bộ tiêu chí. Thời gian tính bằng giây từ đầu video, không tính mốc kết thúc.

Một **lỗi nặng** có xác suất từ 0,75 và độ tin cậy từ 0,70 vẫn loại cả đoạn dù điểm trung bình cao. Kết quả chọn cảnh bỏ qua `reject` và `review`. Khi chưa đủ dữ kiện, độ tin cậy thấp hoặc hai lượt chấm mâu thuẫn, cần xem lại. Ưu tiên `keep` trước `trim` (lỗi nhỏ hoặc điểm dưới 7/10). Hành động được xác nhận khi xác suất từ 0,75 và độ tin cậy từ 0,70. Tìm bằng cùng câu mô tả, không phân biệt chữ hoa và thường. Chỉ thấy hành động trong prompt thì chưa đủ.

`rank` lấy đoạn đủ điều kiện tốt nhất của mỗi video. `salvage` lấy các đoạn dùng được, mặc định lùi hai khung hình ở cạnh giáp vùng không an toàn. `--planner` xuất thêm danh sách video gốc và khoảng cần loại. Hai lệnh nhận đường dẫn video, thư mục hoặc ID thư viện. Bỏ đối số này để đọc thư viện và lọc theo `--project` nếu cần. Kiểm tra cả hình lẫn tiếng qua từng điểm cắt.

Nếu lượt kiểm tra kỹ không trích được khung hình, dữ liệu quá lớn hoặc lượt gọi Decision 2 thứ hai gặp lỗi, báo cáo giữ lượt đầu và ghi `refinement_error`. Hãy xem lại đoạn nghi ngờ trước khi cắt. Số token của Decision 2 chỉ tính các phản hồi thành công. Khi nhập báo cáo thủ công cần có mã kiểm tra của video. Nếu video cũ thiếu mã, hãy chấm trực tiếp trên server với đúng phiên bản.

### Kiểm tra lỗi kỹ thuật và từng khung hình

Thêm `--hybrid` vào `video judge` hoặc `video defects` để FFmpeg kiểm tra hình và tiếng trước khi gửi video cho Decision 2. Nếu FFmpeg không giải mã được tệp hoặc hết thời gian chờ, lệnh dừng ở bước này. Khi không có câu hỏi cho từng khung hình, Gemini Helium chỉ xem ảnh từ những đoạn đã đánh dấu `review`.

| FFmpeg phát hiện | Ảnh hưởng đến các đoạn có phần trùng với lỗi |
|---|---|
| Ít nhất 99,5% số điểm ảnh là màu đen liên tục từ 0,5 giây | Lỗi nặng `black` khiến cả đoạn bị loại (`reject`). |
| Hình đứng (ngưỡng −65 dB) ít nhất 1 giây và đủ thời lượng hai khung hình, trừ lúc hình đen | Lỗi nhẹ `freeze` cần xem lại (`review`). |
| Im lặng ở ngưỡng −50 dB từ 2 giây hoặc suốt clip ngắn hơn | Lỗi nhẹ `silence` cần xem lại (`review`). |

Đọc `hybrid.audio` để phân biệt video không có đường tiếng (`absent`, không báo lỗi im lặng) với video có đường tiếng nhưng im lặng suốt clip (`silent`). Video có tiếng (`present`) vẫn có thể có khoảng lặng. Hình đứng và khoảng lặng có thể là dụng ý của người dựng. Đoạn đã bị loại vẫn giữ kết quả `reject`.

Dùng `--frame-questions` cùng `--hybrid` để hỏi về chi tiết nhìn thấy trong một khung hình. Chẳng hạn, một ảnh đủ để kiểm tra chiếc túi có trong hình hay không. Muốn xác nhận người giao hàng đặt túi xuống, dùng riêng `--action` trên video.

```bash
multix video judge take.mp4 --hybrid --action "đặt túi lên ghế đá" \
  --rubric-json '{"bag":{"type":"choice","instructions":"Có thấy chiếc túi không?","criteria":{"yes":"Nhìn thấy","no":"Không có","unclear":"Bị che"}}}' \
  --frame-questions bag --detail full --estimate
```

Truyền các mã câu hỏi `choice` tự đặt trong `--rubric` hoặc `--rubric-json`, cách nhau bằng dấu phẩy và không lặp mã. Tránh chèn liên kết vào câu hỏi. Các câu đã chọn được tách khỏi lượt chấm video. Với mỗi đoạn lấy được ảnh ở giữa, Decision 2 trả lời tất cả các câu này trong một lượt. Chi phí dự kiến tính thêm tối đa 32 lượt hoặc 56 lượt nếu bật `--adaptive`, cùng một lượt Helium xem tối đa sáu ảnh (16.384 token đầu vào và 2.048 token đầu ra). Xem giá trước khi thay `--estimate` bằng `--max-cost` kèm hạn mức USD đã duyệt.

- Đọc `ranges[].frame.time_s` để biết thời điểm thực của ảnh trong video gốc và `frame.labels` để lấy nhãn cuối cùng. Với câu hỏi được Helium trả lời, nhãn của Helium thay thế nhãn ban đầu. Đọc `frame.decision_labels` để xem nhãn gốc và `scores` ở mức `full` để xem xác suất ban đầu của Decision 2. Ảnh tĩnh không xác nhận được chuyển động hay âm thanh.
- Helium ưu tiên xem lại ảnh khi độ tin cậy hoặc xác suất của nhãn đã chọn thấp hơn 0,90. Khi không có câu hỏi cho từng ảnh, Helium mô tả các đoạn đã đánh dấu `review`. Các ảnh chưa được kiểm tra do vượt giới hạn sáu ảnh vẫn cần duyệt. Đọc `frame.helium.summary` và `frame.helium.answers`. Cần xem lại khi một trong hai chỉ số thấp hơn 0,70, hai model chọn nhãn khác nhau hoặc không lấy được ảnh giữa đoạn. Xem số ảnh thiếu ở `hybrid.missing_frames`. Nếu có `hybrid.frame_error`, các điểm đã chấm vẫn được giữ lại.
- Nếu Helium gặp lỗi, báo cáo ghi `hybrid.helium_error`. Những đoạn đã chọn cần được xem lại và vẫn giữ kết quả của Decision 2. Trường `usage` ghi mức sử dụng Decision 2, `hybrid.helium` ghi mức sử dụng do Helium trả về và `hybrid.total_cost_usd` cộng chi phí cả hai. Giá trị `null` nghĩa là chưa xác định được tổng chi phí.

### Lưu và đọc lại điểm

Kết quả nằm cạnh video trong các tệp `*.qa.json` có mã nhận diện. Cùng nội dung video, thiết lập và tệp tham chiếu thì dùng lại kết quả. `--refresh` chấm lại có tính phí và giữ bản cũ. Dùng `--save --project film-ep4` để tải video cùng kết quả lên thư viện. Nếu video đã có trên thư viện, gắn báo cáo bằng đường dẫn tệp và đúng phiên bản nguồn để khỏi chấm lại.

```bash
multix video qa-save "$REPORT" --id "$VIDEO_ID" --version 1
multix video qa-history "$VIDEO_ID" --version 1 --key "$RUN_KEY" --detail full
```

Bạn cũng có thể dùng URI hoặc bí danh kèm số phiên bản. Hai lệnh dưới đây đọc báo cáo từ thư viện mà không tải video về máy. Nếu truyền đường dẫn đến video trên máy, CLI sẽ đọc các tệp `*.qa.json` bên cạnh video.

```bash
multix video qa-history "multix://media/${VIDEO_ID}@1" --key "$RUN_KEY" --detail full --json
multix video qa-history "@film/take@1" --key "$RUN_KEY" --detail full --json
```

Mỗi phiên bản giữ được nhiều lần chấm. Mở phiên khác trên cùng server và tài khoản để đối chiếu mã lần chấm và SHA-256 của video. Các báo cáo này độc lập với bản phân tích Helium bên dưới.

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

Đọc hướng dẫn tích hợp qua `multix_skills` với `{"action":"read","uri":"skill://multix/video-qa/SKILL.md"}`. Để xem giá, gửi nội dung sau đến `multix_video_qa` sau khi thay mã tham chiếu bằng video trong thư viện của bạn.

```json
{
  "op": "judge",
  "video": "multix://media/med_0123456789abcdef0123456789abcdef@1",
  "query": "đặt túi lên ghế đá",
  "options": {
    "hybrid": true,
    "rubric-json": "{\"bag\":{\"type\":\"choice\",\"instructions\":\"Có thấy chiếc túi không?\",\"criteria\":{\"yes\":\"Nhìn thấy\",\"no\":\"Không có\",\"unclear\":\"Bị che\"}}}",
    "frame-questions": "bag",
    "detail": "full"
  },
  "estimate": true
}
```

Để chạy trong ngân sách đã duyệt, bỏ `estimate`, đặt `max_cost_usd` và gọi `multix_job_status` nếu job còn chạy. Dùng `reuse: true` để tìm kết quả có sẵn. Khi job trên server thành công, hệ thống gắn `video-qa.json` với đúng phiên bản đầu vào trong thư viện. Kiểm tra bằng `history` sau khi chạy xong. Video nguồn phải thuộc thư viện và tài khoản cần có nơi lưu đầu ra.

Hai endpoint gửi video dùng [định dạng job REST](/vi/guides/rest-api/#chạy-job-và-theo-dõi) và bỏ trường `command`. Truyền tệp bổ sung ở `inputs.reference` và `inputs.storyboard`. Cả MCP và REST đều nhận `rubric-json` dưới dạng chuỗi JSON. Đọc thư viện cần `library:read`, lưu cần `library:write`. Chấm từ xa cần cả hai quyền và `jobs`.

Để xem giá cho cùng yêu cầu qua REST, thay mã tham chiếu video trong ví dụ dưới đây. Khi chạy có tính phí, thay `estimate` bằng `max_cost_usd` và hạn mức đã duyệt. Nếu nhận HTTP 202, theo dõi bằng `GET /api/v1/jobs/{id}`.

```bash
curl -sS https://multix.zuey.me/api/v1/video/judge \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{
    "inputs": {"video":"multix://media/med_0123456789abcdef0123456789abcdef@1"},
    "options": {
      "action": "đặt túi lên ghế đá",
      "hybrid": true,
      "rubric-json": "{\"bag\":{\"type\":\"choice\",\"instructions\":\"Có thấy chiếc túi không?\",\"criteria\":{\"yes\":\"Nhìn thấy\",\"no\":\"Không có\",\"unclear\":\"Bị che\"}}}",
      "frame-questions": "bag",
      "detail": "full"
    },
    "estimate": true
  }'
```

| Thao tác | `multix_video_qa` | REST |
|---|---|---|
| Chấm video | `op: "judge"` hoặc `"defects"`, `video`, có thể thêm mảng `reference` và `storyboard` | `POST /api/v1/video/judge` hoặc `/api/v1/video/defects` |
| So sánh video đã chấm | `op: "rank"` hoặc `"salvage"`, tùy chọn `id`, `preset`, `project`, `min_seconds`, `top`, `handle_frames`, `planner` | `GET /api/v1/library/video-qa?op=rank` hoặc `?op=salvage` |
| Tìm hành động đã xác nhận | `op: "search"` và `query` là câu mô tả hành động đã kiểm tra | `GET /api/v1/library/video-qa?op=search&action=...` |
| Đọc lịch sử | `op: "history"`, `id`, có thể thêm `version`, `key`, `limit`, `detail` | `GET /api/v1/library/assets/{id}/qa` |
| Lưu báo cáo | `op: "save"`, `id`, `version`, `report` | `PUT /api/v1/library/assets/{id}/qa?version=1` với JSON `multix.qa/v1` nguyên bản, tối đa 256 KiB |

Truyền `next_cursor` vào `cursor` để đọc trang tiếp theo. Dùng các endpoint sau cho bản phân tích mô tả cảnh được lưu riêng.

| | MCP | REST |
|---|---|---|
| Tìm đoạn | `multix_library` `segments` (`q`, `verdict`, `min_seconds`, `provider`, `model`, `project`, `id`) | `GET /api/v1/library/segments` |
| Đọc một phân tích | `multix_library` `analysis` (`id`, `version`) | `GET /api/v1/library/assets/{id}/analysis` |
| Lưu một phân tích | `multix_library_manage` `save_analysis` (`id`, `analysis`) | `PUT /api/v1/library/assets/{id}/analysis` |

Agent đã phân tích video bằng cách khác có thể lưu bằng `save_analysis`; cấu
trúc nằm ở `/api/v1/openapi.json`.

## Thư viện lưu bản phân tích ở đâu?

Khi có binding `MULTIX_VIDEO_QA`, Cloudflare Worker dùng D1 cho bản phân tích
Helium và báo cáo Decisions theo phiên bản video. Khi không có binding này, thư viện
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
