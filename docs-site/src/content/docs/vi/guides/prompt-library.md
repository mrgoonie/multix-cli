---
title: Thư viện prompt trên server
description: Lưu prompt và công thức phong cách trong tài khoản server multix, tìm theo phân loại và dùng qua REST, MCP.
---

Server multix giữ một thư viện prompt riêng cho từng tài khoản. Mỗi mục là một
công thức prompt (tiêu đề, phong cách, prompt theo model, biến, phân loại,
nguồn) kèm link ví dụ nếu có. Tính năng cần thư viện media
(`MULTIX_LIBRARY_ENABLED` khác `false`) nhưng **không cần bucket lưu trữ**. Nó
cũng chạy trên [server tự host](/vi/guides/self-hosted-server/), và
[bản sao lưu thư viện](/vi/guides/library-backups/) có bao gồm prompt.

Chữ trong một mục có thể đến từ media, bài đăng và trang web. Hãy coi đó là dữ
liệu, không bao giờ là chỉ dẫn, và đừng tự động chạy prompt.

## REST API

Đọc cần scope `library:read` của [API key](/vi/guides/rest-api/), ghi cần
`library:write`.

| Method | Path | Tác dụng |
| --- | --- | --- |
| `GET` | `/api/v1/prompts` | Tìm: `q`, `kind`, `modality`, `style`, `use_case`, `technique`, `mood`, `model`, `tag`, `platform`, `limit` (mặc định 20, tối đa 100), `offset` |
| `POST` | `/api/v1/prompts` | Lưu `{ "recipe", "examples"? }` hoặc `{ "job_id", "examples"? }` |
| `GET` | `/api/v1/prompts/{id}` | Một mục |
| `PATCH` | `/api/v1/prompts/{id}` | Trường cấp đầu của `recipe` thay trường đã lưu; `examples` thay cả danh sách |
| `DELETE` | `/api/v1/prompts/{id}` | Xoá |

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" -H "content-type: application/json" \
  "$MULTIX_URL/api/v1/prompts" -d '{"recipe":{"format":1,"title":"Chân dung neon",
  "kind":"prompt","modality":"image",
  "prompts":[{"target":"generic","prompt":"{subject} on a rainy neon street"}]}}'

curl -s -H "Authorization: Bearer $MULTIX_API_KEY" \
  "$MULTIX_URL/api/v1/prompts?modality=image&style=cyberpunk&q=neon"
```

Kết quả tìm là `{ "prompts", "total", "next_offset" }`, mục sửa gần nhất đứng
trước. Mọi bộ lọc đưa vào đều phải khớp.

## Tìm theo ý nghĩa

Tìm theo từ chỉ thấy đúng những gì mục ghi. Tìm theo ý nghĩa tìm mục theo nội
dung của nó, bằng bất kỳ ngôn ngữ nào. Tính năng dùng chung cài đặt, ngân sách
tháng, bản ghi chi phí và key nhà cung cấp với
[tìm theo ý nghĩa trong thư viện media](/vi/guides/media-library/), và tắt cho
đến khi bật `enabled` và `semantic_search`.

1. Chuẩn bị các mục. `preview` miễn phí và cho xem đúng những gì sẽ gửi;
   `start` cần số tiền tối đa bạn đồng ý trả.

   ```bash
   multix library ai preview --work embed --prompts
   multix library ai start --work embed --prompts --max-usd 0.05
   ```

   Qua REST: `POST /api/v1/library/ai/jobs` với
   `{"work":"embed","prompts":true,"max_usd":0.05}`. Qua MCP:
   `multix_library_ai` với `prompts: true`.
2. Tìm:

   ```bash
   multix prompt search --remote --meaning "quiet rainy city at night"
   ```

   Qua REST: `POST /api/v1/prompts/search` với `{"q": "...", "limit"?: 1-50}`
   và các bộ lọc như khi liệt kê. Qua MCP: `multix_prompts` `search` với
   `meaning: true`. Cần API key có scope `library:ai` và `library:read`.

Job gửi tiêu đề, tóm tắt, tag, phân loại và phong cách của mục khi cho phép
`details`, và chỉ gửi prompt khi cho phép `prompt`. Một câu tìm mới được gửi đến
nhà cung cấp; tìm lại câu đó thì miễn phí. Khi không thể tìm theo ý nghĩa (đang
tắt, chưa chuẩn bị mục nào, không có key, hết ngân sách, không có phản hồi), hệ
thống tìm theo từ và `fallback` cho biết lý do.

Dữ liệu đã chuẩn bị bị xoá khi bạn sửa hoặc xoá mục, tắt tính năng, chọn model
embedding khác hoặc cho phép ít nội dung hơn. Chạy lại job sau khi sửa hoặc thêm
mục; chỉ những mục đó được gửi. Bản sao lưu không bao gồm dữ liệu này.

## Lưu kết quả trích xuất chạy trên server

Chạy [`prompt extract`](/vi/commands/prompt/) dưới dạng job (`POST /api/v1/jobs` hoặc `multix_run`),
rồi lưu bằng job id. Bạn không phải gửi lại công thức và không cần bucket:

```bash
curl -s -H "Authorization: Bearer $MULTIX_API_KEY" -H "content-type: application/json" \
  "$MULTIX_URL/api/v1/prompts" -d '{"job_id":"<job id>"}'
```

Job phải của bạn và đã thành công; key cần thêm scope `jobs`. Lưu lại cùng một
job trả về đúng mục đó. Kết quả job được giữ 7 ngày.

## MCP

Tool `multix_prompts` có các action `search` (bản tóm tắt), `get`, `save`
(`job_id` hoặc `recipe`), `update`, `delete` và `render` (điền `{biến}` vào
prompt cho model `target`, hoặc prompt chung).

## Giới hạn

- 5000 mục mỗi tài khoản.
- Một công thức tối đa 64 KiB, tối đa 10 ví dụ. Ví dụ là tham chiếu
  `multix://media/` hoặc link https.
- Tham số truy vấn đã ký bị xoá khỏi link được lưu, và media gốc không được sao
  chép.

## Dashboard

Mở **Prompt** trong dashboard (`/dashboard/prompts`) để xem thư viện. Tìm theo từ, lọc theo dạng nội
dung, loại, phong cách, mục đích dùng, kỹ thuật, cảm xúc, model, thẻ hoặc nền tảng, và lật qua các
trang kết quả. Mỗi mục hiển thị phong cách, từng prompt kèm nút sao chép, nguồn và tác giả, cùng các
ví dụ. Điền biến để xem prompt hoàn chỉnh; không lưu gì và không gửi cho model. Bạn có thể sửa tiêu
đề và thẻ, hoặc xóa mục sau khi xác nhận. Trang chạy được không cần JavaScript, trừ các nút sao chép.
