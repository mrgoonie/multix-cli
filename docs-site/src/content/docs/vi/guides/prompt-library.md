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
