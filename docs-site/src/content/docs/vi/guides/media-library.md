---
title: Thư viện media
description: Tìm mọi file mà tài khoản trên multix server đã tạo trong một danh sách tìm kiếm được, mở bằng liên kết mới, và thêm file từ máy của bạn hoặc từ trước khi có thư viện. Dùng chính bucket R2 hoặc tương thích S3 của bạn.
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

## Tải file từ máy của bạn lên

Tạo một API key có scope `library:write` và đặt vào `MULTIX_API_KEY`. Sau đó nêu
tên các file:

```bash
multix library upload logo.png intro.mp4
multix library upload logo.png --dry-run   # chỉ kiểm tra file
```

Mỗi file đi thẳng từ máy bạn tới bucket của bạn, tối đa 500 MB. Nếu đứt giữa
chừng, việc tải được thử lại; chạy lại cùng lệnh sau đó sẽ tiếp tục phần còn dở.
File thư viện đã có sẽ không bị gửi lần hai.

Dùng `MULTIX_REMOTE_URL` hoặc `--url` để chọn server khác.

## Giữ kết quả trên máy trong thư viện

File do các lệnh multix tạo trên máy bạn sẽ nằm lại ở máy. Muốn chúng cũng có
trong thư viện, hãy bật đồng bộ:

```bash
multix library sync on       # từ giờ, file của mỗi lệnh được gửi khi lệnh kết thúc
multix library sync status   # đã gửi gì và còn gì đang chờ
multix library sync off      # dừng; file đã gửi vẫn ở trong thư viện
```

Đồng bộ tắt cho đến khi bạn làm việc này, và khi tắt thì không có gì được gửi.
Thiết lập áp dụng cho máy này và cho tài khoản của key trong `MULTIX_API_KEY`.

- Chỉ gửi file do chính multix tạo, lấy từ
  [lịch sử chạy](/vi/reference/for-ai-agents/#lịch-sử-chạy). Multix không bao
  giờ lục tìm trong thư mục của bạn, và bỏ qua file bạn đã sửa, thay hoặc xóa.
  Multix nhận ra điều đó nhờ mã kiểm tra trong lịch sử chạy. File trên 64 MB do
  phiên bản multix cũ tạo không có mã này (`no_checksum`) nên cũng bị bỏ qua: hãy
  gửi chúng bằng `multix library upload`.
- Server biết tên, dung lượng, mã kiểm tra và loại của file, cùng lệnh, nhà cung
  cấp và model đã tạo ra nó. Prompt và tên thư mục không được gửi.
- Làm việc offline vẫn ổn: lệnh vẫn thành công, một cảnh báo cho biết file đang
  chờ, và lệnh tạo file tiếp theo sẽ gửi chúng. `multix library sync run` gửi
  ngay; thêm `--dry-run` để chỉ xem danh sách.
- `sync on --since 7d` gồm cả file của 7 ngày qua, và `--project site` gắn nhãn
  cho file.
- Lần chạy với `MULTIX_HISTORY=0` không được ghi lại nên file của nó không được
  gửi.

## Tìm và mở file

**Trong Dashboard**, mở **Thư viện media**: tìm theo tên, lọc theo loại, và chọn
một file để mở. Bạn cũng có thể thêm file tối đa 15 MB tại đó.

**Từ terminal**, với API key trong `MULTIX_API_KEY`:

```bash
multix library list --kind image --search logo
multix library download med_…            # lưu file về đây
multix library download med_… --link     # hoặc in một liên kết để chia sẻ
```

**Từ trợ lý AI** đã kết nối với [MCP server](/vi/guides/mcp-server/), chỉ cần
hỏi, ví dụ "tìm logo tôi tạo tuần trước". Trợ lý dùng tool `multix_library`, và
`multix_library_manage` để thêm file khi bạn yêu cầu.

**Qua REST:**

```bash
curl "https://mcp.multix.zuey.me/api/v1/library/assets?kind=image&q=logo" \
  -H "Authorization: Bearer $MULTIX_API_KEY"
```

Cả bốn cách đều cho cùng danh sách file với cùng id. Các bộ lọc:

| Tham số | Tác dụng |
|---|---|
| `q` | Các từ trong tên file; không phân biệt hoa thường và dấu. |
| `kind` | `image`, `video`, `audio`, `document`, `model` (3D) hoặc `other`. |
| `source` | `generated` (do job trên server tạo), `synced` (đồng bộ) hoặc `uploaded` (tải lên). |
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
file, và `library:write` để tải file lên hoặc bắt đầu quét. Cả hai không được tick sẵn, và key tạo
trước đây không có: hãy tạo key mới. Mỗi tài khoản chỉ thấy file của mình.

## Tắt thư viện

Nếu bạn vận hành server, đặt `MULTIX_LIBRARY_ENABLED=false` rồi khởi động lại
(hoặc deploy lại) để tắt thư viện. Job, nơi lưu và mọi thứ khác hoạt động như
cũ, không file nào trong bucket bị động đến, và danh sách được giữ nguyên. Khi
bật lại, chạy lần quét ở trên để thêm file của các job đã chạy trong lúc tắt.
