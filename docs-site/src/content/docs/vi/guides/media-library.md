---
title: Thư viện media
description: Tìm mọi file mà tài khoản trên multix server đã tạo trong một danh sách tìm kiếm được, mở bằng liên kết mới, và thêm các file có từ trước khi có thư viện. Dùng chính bucket R2 hoặc tương thích S3 của bạn.
---

Multix server ([bản hosted](/vi/guides/mcp-server/) hoặc
[tự host](/vi/guides/self-hosted-server/)) giữ danh sách các file mà job lưu vào
bucket của bạn, nên nhiều ngày sau bạn vẫn tìm lại được file mà không cần job id
hay liên kết cũ. File vẫn nằm trong bucket của bạn. Thư viện chỉ giữ thông tin
về file: tên, loại, dung lượng, thời điểm tạo, và được tạo bởi lệnh, nhà cung
cấp và model nào.

Thư viện không bao giờ lưu key của bucket, liên kết hay prompt.

## Những gì được thêm vào

Cấu hình [nơi lưu đầu ra](/vi/guides/rest-api/#lưu-trữ-đầu-ra) một lần. Từ đó,
file của mỗi job tự xuất hiện, thường chỉ vài giây sau khi job kết thúc:

- Bạn không cần chờ job hay hỏi kết quả của nó.
- Khi job lỗi, bị hủy hoặc bị sập, những file đã tới bucket vẫn được thêm.
- File chưa tới bucket không bị liệt kê như đã tới. `GET /library` nêu tên nó
  trong `skipped_files` kèm lý do: `too_large` (trên 500 MB), `failed` (lỗi tải
  lên), `not_sent` (job bị dừng trước đó) hoặc `missing` (không thấy trong
  bucket).

Nếu không đọc được bucket hoặc cài đặt lưu trữ của bạn, thư viện thử lại trong khoảng 30 ngày.

Trường nào server không biết, như thời lượng của ảnh hay mã kiểm tra của file có
từ trước khi có thư viện, sẽ là `null`.

## Thêm các file cũ

File của những job chạy trước khi có thư viện được thêm bằng một lần quét. Lần
quét chỉ đọc các thư mục multix đã tạo cho tài khoản của bạn, không bao giờ sửa
hay xóa gì trong bucket. Xem trước rồi mới thêm:

```bash
curl -X POST https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{ "dry_run": true }'
curl https://mcp.multix.zuey.me/api/v1/library/backfill \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Gửi `{}` để thêm file. Việc quét chạy trên server; route `GET` cho biết số file
đã quét (`scanned`), đã thêm (`added`), đã có sẵn (`existing`), bỏ qua vì không
phải file của job (`excluded`), và đã thay đổi kể từ khi được thêm
(`conflicts`). Nếu bị gián đoạn, lần quét chạy tiếp từ chỗ dừng; chạy lại cũng
không thêm trùng.

Nếu trước đây bạn từng đổi thư mục lưu (`prefix`), hãy nêu các thư mục cũ:
`{ "directories": ["old-folder"] }`, tối đa 5.

## Tìm và mở file

```bash
curl "https://mcp.multix.zuey.me/api/v1/library/assets?kind=image&q=logo" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

| Tham số | Tác dụng |
|---|---|
| `q` | Các từ trong tên file; không phân biệt hoa thường và dấu. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) hoặc `other`. |
| `provider`, `project`, `job_id` | Khớp chính xác. |
| `limit`, `cursor` | Tối đa 100 file mỗi trang (mặc định 50), mới nhất trước. Truyền `next_cursor` để lấy trang tiếp theo. |

Mỗi file có một `id` không bao giờ đổi và một `ref` dạng `multix://media/med_…`.
Cả hai vẫn dùng được khi liên kết đã hết hạn. Để mở file, xin một liên kết mới:

```bash
curl https://mcp.multix.zuey.me/api/v1/library/assets/med_…/download \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Liên kết dùng được trong một giờ, hoặc theo `expires_seconds` (60 đến 604800), và
không bao giờ lâu hơn
[thời hạn liên kết](/vi/guides/mcp-server/#thời-hạn-liên-kết-và-lưu-giữ) của bạn.
Trong thời gian đó ai có liên kết cũng mở được file, nên hãy giữ nó như mật
khẩu.

`status` cho biết file có mở được không:

| `status` | Ý nghĩa |
|---|---|
| `ready` | File có trong bucket ở lần thấy gần nhất. |
| `disconnected` | File nằm ở bucket khác với bucket đang kết nối. Kết nối lại bucket đó để mở; không có gì bị mất. |
| `missing` | Bucket không còn file này, ví dụ sau khi một quy tắc dọn dẹp xóa nó. |

`public: true` nghĩa là bucket của bạn còn có một địa chỉ công khai
(`public_base_url`). Kiểm tra quyền của thư viện không bảo vệ được file mà bucket
cho mọi người xem.

## Quyền truy cập

API key cần [scope](/vi/guides/rest-api/#scope) `library:read` để liệt kê và mở
file, và `library:write` để bắt đầu quét. Cả hai không được tick sẵn, và key tạo
trước đây không có: hãy tạo key mới. Mỗi tài khoản chỉ thấy file của mình.

## Tắt thư viện

Nếu bạn vận hành server, đặt `MULTIX_LIBRARY_ENABLED=false` rồi khởi động lại
(hoặc deploy lại) để tắt thư viện. Job, nơi lưu và mọi thứ khác hoạt động như
cũ, không file nào trong bucket bị động đến, và danh sách được giữ nguyên. Khi
bật lại, chạy lần quét ở trên để thêm file của các job đã chạy trong lúc tắt.
